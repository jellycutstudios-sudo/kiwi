import { useState, useEffect, useCallback, useRef } from 'react';
import { useSearchParams, Link, useNavigate } from 'react-router-dom';
import { useAuthStore } from '../stores/authStore';
import toast from 'react-hot-toast';
import { Eye, EyeOff, ArrowLeft, Delete } from 'lucide-react';
import { createUserWithEmailAndPassword, sendPasswordResetEmail } from 'firebase/auth';
import { doc, setDoc, collection, serverTimestamp, query, where, getDocs } from 'firebase/firestore';
import { auth, db } from '../firebase';
import { notifyAdminOfNewTrial } from '../utils/sendTrialNotification';

export default function Login() {
  const navigate = useNavigate();
  const [searchParams] = useSearchParams();
  const { loginWithEmail, loginWithPin, loading, error, clearError } = useAuthStore();
  // Derive initial mode from URL query param at mount — no useEffect needed
  const [mode, setMode] = useState(() => {
    const queryMode = searchParams.get('mode');
    if (queryMode === 'register' || queryMode === 'pin' || queryMode === 'email') {
      return queryMode;
    }
    return 'email';
  });

  // Demo credentials are only pre-filled in dev/demo builds.
  // Set VITE_ENABLE_DEMO=true in your .env to enable them.
  const isDemoMode = import.meta.env.VITE_ENABLE_DEMO === 'true';
  const [identifier, setIdentifier] = useState(() => isDemoMode && searchParams.get('demo') === 'admin' ? 'demo@kiwi.com' : '');
  const [password, setPassword] = useState(() => isDemoMode && searchParams.get('demo') === 'admin' ? 'password123' : '');
  const [showPw, setShowPw] = useState(false);
  const [pin, setPin] = useState('');
  const pinRef = useRef('');
  const updatePin = useCallback((nextOrFn) => {
    const next = typeof nextOrFn === 'function' ? nextOrFn(pinRef.current) : nextOrFn;
    pinRef.current = next;
    setPin(next);
    return next;
  }, []);
  const [restaurantId, setRestaurantId] = useState(() => {
    if (isDemoMode && searchParams.get('demo') === 'staff') return 'rest1';
    return '';
  });

  // Registration states (Minimal 3 fields: Name, Mobile/Email, Password)
  const [regContact, setRegContact] = useState('');
  const [regPassword, setRegPassword] = useState('');
  const [regRestName, setRegRestName] = useState('');
  const [registering, setRegistering] = useState(false);

  // Clear any leftover auth errors on mount or mode change
  useEffect(() => {
    clearError();
  }, [mode, clearError]);

  const handleLogin = async (e) => {
    e.preventDefault();
    clearError();
    const cleanId = String(identifier || '').trim();
    const cleanPw = String(password || '').trim();
    if (!cleanId) {
      toast.error('Please enter your mobile number or email');
      return;
    }
    if (!cleanPw) {
      toast.error('Please enter your password');
      return;
    }
    const res = await loginWithEmail(cleanId, cleanPw);
    if (!res.ok) {
      toast.error(res.error);
    } else {
      toast.success('Welcome back!');
      const role = useAuthStore.getState().staffDoc?.role;
      if (role === 'super_admin') {
        navigate('/admin/restaurants', { replace: true });
      } else {
        navigate('/dashboard', { replace: true });
      }
    }
  };

  const submitPin = useCallback(async (p) => {
    const targetRest = String(restaurantId || '').trim();
    if (!targetRest) {
      toast.error('Please enter your Restaurant ID first');
      updatePin('');
      document.getElementById('login-restaurant-id')?.focus();
      return;
    }
    const res = await loginWithPin(targetRest, p);
    if (!res.ok) {
      toast.error(res.error);
      updatePin('');
    } else {
      toast.success('Welcome!');
      const role = res.role || useAuthStore.getState().staffDoc?.role;
      if (role === 'kitchen') {
        navigate('/kds', { replace: true });
      } else if (['waiter', 'server', 'runner', 'captain'].includes(role)) {
        navigate('/tables', { replace: true });
      } else if (role === 'cashier') {
        navigate('/pos', { replace: true });
      } else {
        navigate('/dashboard', { replace: true });
      }
    }
  }, [restaurantId, loginWithPin, navigate, updatePin]);

  const handlePinKey = useCallback((key) => {
    if (!String(restaurantId || '').trim()) {
      toast.error('Please enter your Restaurant ID first');
      document.getElementById('login-restaurant-id')?.focus();
      return;
    }
    if (pinRef.current.length >= 4) return;
    const next = updatePin(pinRef.current + key);
    if (next.length === 4) {
      submitPin(next);
    }
  }, [restaurantId, submitPin, updatePin]);

  // Support typing PIN via physical keyboard on desktop
  useEffect(() => {
    if (mode !== 'pin') return;

    const handleKeyDown = (e) => {
      // Don't capture keys if typing in the Restaurant ID input
      if (document.activeElement?.id === 'login-restaurant-id') return;

      if (/^[0-9]$/.test(e.key)) {
        e.preventDefault();
        handlePinKey(e.key);
      } else if (e.key === 'Backspace' || e.key === 'Delete') {
        e.preventDefault();
        updatePin((p) => p.slice(0, -1));
      }
    };

    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, [mode, handlePinKey, updatePin]);

  const handleRegister = async (e) => {
    e.preventDefault();
    if (!regRestName.trim() || !regContact.trim() || !regPassword.trim()) {
      toast.error('Please fill in all required fields');
      return;
    }

    const isEmail = regContact.includes('@');
    let authEmail;
    let phone = '';

    if (isEmail) {
      authEmail = regContact.trim().toLowerCase();
    } else {
      const cleanDigits = regContact.replace(/\D/g, '');
      if (cleanDigits.length < 10) {
        toast.error('Please enter a valid 10-digit mobile number or email');
        return;
      }
      phone = cleanDigits.slice(-10);
      authEmail = `${phone}@phone.dineos.com`;
    }

    setRegistering(true);
    let cred = null;
    try {
      // 1. Create Firebase Auth user
      cred = await createUserWithEmailAndPassword(auth, authEmail, regPassword);
      const uid = cred.user.uid;

      // 2. Prepare restaurant document reference & generate unique URL slug
      const restDocRef = doc(collection(db, 'restaurants'));
      const newRestId = restDocRef.id;

      const baseSlug = regRestName.trim().toLowerCase().replace(/[^\w\s-]/g, '').replace(/[\s_-]+/g, '-').replace(/^-+|-+$/g, '') || 'store';
      let slug = baseSlug;
      try {
        const slugQ = query(collection(db, 'restaurants'), where('slug', '==', slug));
        const slugSnap = await getDocs(slugQ);
        if (!slugSnap.empty) {
          slug = `${baseSlug}-${Math.floor(100 + Math.random() * 900)}`;
        }
      } catch (err) {
        console.warn('Could not check slug uniqueness:', err);
      }

      // 3. Write restaurant document with 'pending' status
      await setDoc(restDocRef, {
        name: regRestName.trim(),
        slug: slug,
        currency: 'INR',
        phone: phone || '',
        email: authEmail,
        modes: ['pos'],
        taxConfig: { type: 'none' },
        createdAt: serverTimestamp(),
        ownerUid: uid,
        status: 'pending',
      });

      // 4. Write user profile document (owner name derived from restaurant name)
      const ownerName = regRestName.trim();
      await setDoc(doc(db, 'users', uid), {
        uid: uid,
        name: ownerName,
        email: authEmail,
        phone: phone || '',
        role: 'admin',
        restaurantId: newRestId,
        createdAt: serverTimestamp(),
      });

      // 5. Send automated email notification to admin
      notifyAdminOfNewTrial({
        restaurantName: regRestName.trim(),
        ownerName: ownerName,
        email: isEmail ? authEmail : '',
        phone: phone || '',
        address: '',
        currency: 'INR',
        restaurantId: newRestId,
      });

      // 6. Immediately load user data into authStore so state has restaurant details
      await useAuthStore.getState().loadUserData(cred.user);

      toast.success('Registration successful! Awaiting Super Admin approval.');
    } catch (err) {
      console.error(err);
      // Clean up orphaned auth user if Firestore write failed
      if (cred?.user && err.code !== 'auth/email-already-in-use') {
        try {
          await cred.user.delete();
        } catch {}
      }
      let errorMsg;
      if (err.code === 'auth/email-already-in-use') {
        errorMsg = isEmail ? 'This email is already registered.' : 'This mobile number is already registered.';
      } else if (err.code === 'auth/network-request-failed') {
        errorMsg = 'Unable to reach the authentication server. Please check your internet connection or disable any ad blockers / Brave Shields for this page.';
      } else if (err.code === 'auth/weak-password') {
        errorMsg = 'Password should be at least 6 characters.';
      } else if (err.code === 'auth/invalid-email') {
        errorMsg = 'Invalid email address format.';
      } else {
        errorMsg = err.message || 'An unexpected error occurred.';
      }
      toast.error('Registration failed: ' + errorMsg);
    } finally {
      setRegistering(false);
    }
  };  return (
    <div className="login-page" data-theme="light">
      <div className="login-form-panel">
        <div className="login-form-card">
          {/* Minimal Top Header Row */}
          <div className="login-header-row">
            <Link to="/" className="login-back-btn" title="Back to Home" aria-label="Back to Home">
              <ArrowLeft size={18} />
            </Link>
            <div className="login-logo-wrap">
              <img src="/logorupos.svg" alt="RUPOS" />
            </div>
            <div className="login-header-placeholder" />
          </div>

          {/* Touch-Friendly Segmented Mode Toggle */}
          <div className="login-mode-toggle" role="tablist">
            {[
              { m: 'email', label: 'Admin' },
              { m: 'pin',   label: 'Staff' },
              { m: 'register', label: 'Register' },
            ].map(item => (
              <button
                key={item.m}
                id={`login-mode-${item.m}`}
                onClick={() => {
                  setMode(item.m);
                  clearError();
                  updatePin('');
                  if (item.m === 'pin' && !(isDemoMode && searchParams.get('demo') === 'staff')) {
                    setRestaurantId('');
                  }
                }}
                className={`login-mode-btn ${mode === item.m ? 'active' : ''}`}
                type="button"
                role="tab"
                aria-selected={mode === item.m}
              >
                {item.label}
              </button>
            ))}
          </div>

          {error && (() => {
            const isPinMsg = error.toLowerCase().includes('pin') || error.toLowerCase().includes('terminal locked');
            if (mode === 'pin' && !isPinMsg) return null;
            if (mode === 'email' && isPinMsg) return null;
            return <div className="login-error-msg">{error}</div>;
          })()}

          {/* ── Admin email / mobile login ── */}
          {mode === 'email' ? (
            <form onSubmit={handleLogin} className="login-form">
              <div className="form-group">
                <label className="form-label" htmlFor="login-email">Mobile Number or Email</label>
                <input
                  id="login-email"
                  className="form-input"
                  type="text"
                  autoComplete="username"
                  placeholder="name@restaurant.com"
                  value={identifier}
                  onChange={e => {
                    setIdentifier(e.target.value);
                    if (error) clearError();
                  }}
                  required
                />
              </div>
              <div className="form-group">
                <label className="form-label" htmlFor="login-password">Password</label>
                <div className="password-input-wrapper">
                  <input
                    id="login-password"
                    className="form-input password-input"
                    type={showPw ? 'text' : 'password'}
                    autoComplete="current-password"
                    placeholder="Enter your password"
                    value={password}
                    onChange={e => {
                      setPassword(e.target.value);
                      if (error) clearError();
                    }}
                    required
                  />
                  <button
                    type="button"
                    onClick={() => setShowPw(!showPw)}
                    className="password-toggle-btn"
                    aria-label={showPw ? 'Hide password' : 'Show password'}
                    aria-pressed={showPw}
                  >
                    {showPw ? <EyeOff size={18} /> : <Eye size={18} />}
                  </button>
                </div>
              </div>
              <button
                id="login-submit-btn"
                className="login-submit-btn"
                type="submit"
                disabled={loading}
              >
                {loading ? 'Signing in…' : 'Sign In'}
              </button>
              <div className="login-forgot-wrapper">
                <button
                  type="button"
                  onClick={async () => {
                    if (!identifier.trim()) {
                      toast.error('Please enter your email above to reset password.');
                      return;
                    }
                    if (!identifier.includes('@')) {
                      toast.error('Password reset emails require your registered email.');
                      return;
                    }
                    try {
                      await sendPasswordResetEmail(auth, identifier.trim().toLowerCase());
                      toast.success('Password reset email sent! Check your inbox.');
                    } catch (err) {
                      toast.error('Failed to send reset email: ' + err.message);
                    }
                  }}
                  className="login-forgot-btn"
                >
                  Forgot password?
                </button>
              </div>
            </form>

          /* ── Staff PIN login ── */
          ) : mode === 'pin' ? (
            <div className="login-form">
              <div className="form-group login-rest-id-group">
                <label className="form-label" htmlFor="login-restaurant-id">Restaurant ID</label>
                <input
                  id="login-restaurant-id"
                  className="form-input"
                  placeholder="Enter Restaurant ID (e.g. kiwi or rest1)"
                  value={restaurantId}
                  onChange={e => {
                    setRestaurantId(e.target.value);
                    if (error) clearError();
                  }}
                  onKeyDown={e => {
                    if (e.key === 'Enter') {
                      e.preventDefault();
                      if (e.target.value.trim()) {
                        document.getElementById('login-restaurant-id')?.blur();
                      }
                    }
                  }}
                  autoComplete="off"
                  autoFocus={mode === 'pin'}
                />
              </div>

              <div className="pin-dots">
                {[0, 1, 2, 3].map(i => (
                  <div key={i} className={`pin-dot ${i < pin.length ? 'filled' : ''}`} />
                ))}
              </div>

              <div className="pin-pad">
                {['1', '2', '3', '4', '5', '6', '7', '8', '9', '', '0', 'delete'].map((k, i) => (
                  <button
                    key={i}
                    id={k ? `pin-key-${k}` : undefined}
                    className={`pin-key ${k === '' ? 'empty' : ''}`}
                    onClick={() => {
                      if (k === 'delete') updatePin(p => p.slice(0, -1));
                      else if (k) handlePinKey(k);
                    }}
                    disabled={loading || k === ''}
                    type="button"
                    aria-label={k === 'delete' ? 'Delete digit' : k || 'empty'}
                  >
                    {k === 'delete' ? <Delete size={20} /> : k}
                  </button>
                ))}
              </div>

              {loading && <div className="login-verifying">Verifying PIN…</div>}
            </div>

          /* ── Minimal 3-Field Registration ── */
          ) : (
            <div className="login-form register-form">
              <form onSubmit={handleRegister} className="register-form-inner">
                <div className="form-group">
                  <label className="form-label" htmlFor="reg-rest-name">Restaurant Name</label>
                  <input
                    id="reg-rest-name"
                    autoComplete="organization"
                    className="form-input"
                    placeholder="e.g. Delicious Cafe"
                    value={regRestName}
                    onChange={e => setRegRestName(e.target.value)}
                    required
                    autoFocus
                  />
                </div>

                <div className="form-group">
                  <label className="form-label" htmlFor="reg-email">Mobile Number or Email</label>
                  <input
                    id="reg-email"
                    autoComplete="username"
                    className="form-input"
                    type="text"
                    placeholder="9876543210 or name@example.com"
                    value={regContact}
                    onChange={e => setRegContact(e.target.value)}
                    required
                  />
                </div>

                <div className="form-group">
                  <label className="form-label" htmlFor="reg-password">Password</label>
                  <div className="password-input-wrapper">
                    <input
                      id="reg-password"
                      className="form-input password-input"
                      type={showPw ? 'text' : 'password'}
                      autoComplete="new-password"
                      placeholder="At least 6 characters"
                      value={regPassword}
                      onChange={e => setRegPassword(e.target.value)}
                      required
                      minLength={6}
                    />
                    <button
                      type="button"
                      className="password-toggle-btn"
                      onClick={() => setShowPw(!showPw)}
                      aria-label={showPw ? 'Hide password' : 'Show password'}
                      aria-pressed={showPw}
                    >
                      {showPw ? <EyeOff size={16} /> : <Eye size={16} />}
                    </button>
                  </div>
                </div>

                <button
                  id="reg-submit-btn"
                  className="login-submit-btn"
                  type="submit"
                  disabled={registering}
                  style={{ marginTop: '8px' }}
                >
                  {registering ? 'Creating Workspace…' : 'Register Restaurant'}
                </button>
              </form>
            </div>
          )}
        </div>

        <div className="login-footer-credits">
          © {new Date().getFullYear()} RUPOS • Restaurant Operating System
        </div>
      </div>
    </div>
  );
}
