import { useState, useEffect, useRef, useCallback } from 'react';
import { useTranslation } from 'react-i18next';
import { doc, getDoc, setDoc } from 'firebase/firestore';
import { db } from '../../firebase';
import { useAuthStore } from '../../stores/authStore';
import { X, User, Check, Sparkles, MessageSquare, Trash2, Award } from 'lucide-react';
import toast from 'react-hot-toast';

export default function CustomerModal({
  isOpen,
  onClose,
  initialPhone = '',
  restaurant,
  customer,
  customerName = '',
  customerPhone = '',
  onAttach,
  onDetach,
  allowSkip = false,
  onSkip,
  inline = false,
  orderType = 'dine-in'
}) {
  const { t } = useTranslation();
  const { ensureAnonymousAuth } = useAuthStore();
  const [phone, setPhone] = useState('');
  const [name, setName] = useState('');
  const [address, setAddress] = useState('');
  const [gstin, setGstin] = useState('');
  const [showAddress, setShowAddress] = useState(false);
  const [showGstin, setShowGstin] = useState(false);
  const [isExisting, setIsExisting] = useState(null);
  const [existingProfile, setExistingProfile] = useState(null);
  const [isSearching, setIsSearching] = useState(false);
  const [isSaving, setIsSaving] = useState(false);

  const phoneInputRef = useRef(null);
  const nameInputRef = useRef(null);

  const lookupCustomer = useCallback(async (numStr) => {
    const clean = numStr.replace(/\D/g, '');
    if (clean.length < 8 || !restaurant?.id) {
      setIsExisting(null);
      setExistingProfile(null);
      return;
    }

    setIsSearching(true);
    try {
      if (ensureAnonymousAuth) await ensureAnonymousAuth();
      const docRef = doc(db, 'restaurants', restaurant.id, 'customers', clean);
      const docSnap = await getDoc(docRef);

      if (docSnap.exists()) {
        const data = { id: docSnap.id, ...docSnap.data() };
        setIsExisting(true);
        setExistingProfile(data);
        setName(prev => (prev && prev.trim() ? prev : (data.name || '')));
        if (data.address) {
          setAddress(prev => (prev && prev.trim() ? prev : (data.address || '')));
        }
        if (data.gstin) {
          setGstin(prev => (prev && prev.trim() ? prev : (data.gstin || '')));
          setShowGstin(true);
        }
      } else {
        setIsExisting(false);
        setExistingProfile(null);
      }
    } catch (e) {
      console.warn('Customer lookup error:', e?.message);
    } finally {
      setIsSearching(false);
    }
  }, [restaurant?.id, ensureAnonymousAuth]);

  // Sync state ONLY when modal opens (never on every keystroke!)
  useEffect(() => {
    if (!isOpen) return;

    const startPhone = (initialPhone || customerPhone || customer?.phone || '').replace(/\D/g, '');
    const startName = customerName || customer?.name || '';
    const startAddress = customer?.address || '';
    const startGstin = customer?.gstin || '';
    setPhone(startPhone);
    setName(startName);
    setAddress(startAddress);
    setGstin(startGstin);
    setShowAddress(orderType === 'delivery' || Boolean(startAddress));
    setShowGstin(Boolean(startGstin));
    setIsExisting(customer ? true : null);
    setExistingProfile(customer || null);

    // Initial lookup if phone is already provided
    if (startPhone.length >= 10) {
      lookupCustomer(startPhone);
      // Only focus name if the complete 10-digit phone was already provided before opening!
      setTimeout(() => nameInputRef.current?.focus(), 80);
    } else {
      if (startPhone.length >= 8) lookupCustomer(startPhone);
      setTimeout(() => phoneInputRef.current?.focus(), 80);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [isOpen]);

  const handlePhoneChange = (e) => {
    const val = e.target.value;
    setPhone(val);
    const clean = val.replace(/\D/g, '');
    if (clean.length >= 8) {
      lookupCustomer(clean);
    } else {
      setIsExisting(null);
      setExistingProfile(null);
    }
  };

  const handleSave = async (e) => {
    if (e) e.preventDefault();

    const cleanPhone = phone.replace(/\D/g, '');
    const cleanName = name.trim();
    const cleanAddress = address.trim();

    if (cleanPhone.length > 0 && cleanPhone.length < 8) {
      toast.error('Enter at least 8 digits for mobile, or leave mobile blank');
      phoneInputRef.current?.focus();
      return;
    }

    if (!cleanPhone && !cleanName && !cleanAddress) {
      toast.error('Enter a mobile number, name, or address');
      return;
    }

    const cleanGstin = gstin.trim().toUpperCase();
    if (cleanGstin && !/^[0-9]{2}[A-Z]{5}[0-9]{4}[A-Z]{1}[1-9A-Z]{1}Z[0-9A-Z]{1}$/.test(cleanGstin)) {
      toast.error('Enter a valid 15-character GSTIN (e.g. 27AAAAA0000A1Z5)');
      return;
    }

    const finalName = cleanName || existingProfile?.name || 'Customer';
    const finalAddress = cleanAddress || existingProfile?.address || '';
    setIsSaving(true);

    const payload = {
      name: finalName,
      phone: cleanPhone,
      address: finalAddress,
      gstin: cleanGstin || existingProfile?.gstin || '',
      points: existingProfile?.points || customer?.points || 0,
      khataBalance: existingProfile?.khataBalance || customer?.khataBalance || 0,
      visitCount: (existingProfile?.visitCount || customer?.visitCount || 0) + 1,
      lifetimeSpend: existingProfile?.lifetimeSpend || customer?.lifetimeSpend || 0,
      updatedAt: new Date()
    };

    try {
      if (restaurant?.id && cleanPhone.length >= 8) {
        await ensureAnonymousAuth();
        await setDoc(doc(db, 'restaurants', restaurant.id, 'customers', cleanPhone), payload, { merge: true });
      }
      onAttach(payload);
      toast.success(
        cleanPhone ? `Attached: ${finalName} (${cleanPhone})` : `Attached: ${cleanName || finalAddress}`,
        { icon: '👤' }
      );
      onClose();
    } catch (err) {
      console.warn('Customer save error:', err?.message);
      // Fallback: attach directly to current order
      onAttach(payload);
      toast.success(`Attached to order: ${cleanName || finalAddress || finalName}`);
      onClose();
    } finally {
      setIsSaving(false);
    }
  };

  useEffect(() => {
    if (!isOpen || !inline) return;
    const handleEsc = (e) => {
      if (e.key === 'Escape') {
        onClose?.();
      }
    };
    window.addEventListener('keydown', handleEsc);
    return () => window.removeEventListener('keydown', handleEsc);
  }, [isOpen, inline, onClose]);

  if (!isOpen) return null;

  const isWaActive = Boolean(
    (restaurant?.whatsapp?.enabled || restaurant?.settings?.whatsapp?.enabled) &&
    (restaurant?.whatsapp?.phoneNumberId || restaurant?.settings?.whatsapp?.phoneNumberId)
  );

  if (inline) {
    const cleanDigits = phone.replace(/\D/g, '');
    const isSaveDisabled = isSaving || (cleanDigits.length === 0 ? (!name.trim() && !address.trim()) : cleanDigits.length < 8);

    return (
      <div className="cart-inline-customer-panel" role="region" aria-label="Customer details">
        <div className="cart-inline-customer-head">
          <div style={{ display: 'flex', alignItems: 'center', gap: 7, minWidth: 0 }}>
            <User size={14} style={{ color: 'var(--accent, #3b82f6)', flexShrink: 0 }} />
            <span style={{ fontSize: 12.5, fontWeight: 800, color: 'var(--text)' }}>
              {customer ? 'Edit Customer' : (orderType === 'delivery' ? 'Delivery Customer' : 'Customer')}
            </span>
            {isSearching ? (
              <span style={{ fontSize: 10.5, color: 'var(--text-3)' }}>Searching...</span>
            ) : isExisting === true ? (
              <span className="cart-inline-cust-badge is-returning">
                <Check size={10} /> Returning
              </span>
            ) : isExisting === false ? (
              <span className="cart-inline-cust-badge is-new">
                <Sparkles size={10} /> New
              </span>
            ) : null}
          </div>
          <button
            type="button"
            id="customer-inline-close-btn"
            className="cart-inline-customer-close"
            onClick={onClose}
            title="Close customer form"
            aria-label="Close customer form"
          >
            <X size={15} strokeWidth={2.3} />
          </button>
        </div>

        <form onSubmit={handleSave} className="cart-inline-customer-form">
          <div className="cart-inline-customer-grid">
            <div style={{ position: 'relative' }}>
              <input
                ref={phoneInputRef}
                id="customer-inline-phone-input"
                type="tel"
                className="form-input customer-modal-input cart-inline-cust-input"
                placeholder="10-digit mobile"
                value={phone}
                onChange={handlePhoneChange}
                onKeyDown={e => {
                  if (e.key === 'Enter') {
                    e.preventDefault();
                    if (!name.trim()) {
                      nameInputRef.current?.focus();
                    } else {
                      handleSave(e);
                    }
                  }
                }}
                style={{
                  paddingRight: phone ? 32 : 11,
                  background: isExisting === false
                    ? 'rgba(59, 130, 246, 0.12)'
                    : isExisting === true
                      ? 'rgba(16, 185, 129, 0.12)'
                      : undefined
                }}
              />
              {phone && (
                <button
                  type="button"
                  onClick={() => {
                    setPhone('');
                    setIsExisting(null);
                    setExistingProfile(null);
                    phoneInputRef.current?.focus();
                  }}
                  aria-label="Clear mobile"
                  style={{
                    position: 'absolute',
                    right: 6,
                    top: '50%',
                    transform: 'translateY(-50%)',
                    width: 24,
                    height: 24,
                    borderRadius: '50%',
                    background: 'rgba(148, 163, 184, 0.2)',
                    border: 'none',
                    color: 'var(--text-2)',
                    display: 'flex',
                    alignItems: 'center',
                    justifyContent: 'center',
                    cursor: 'pointer'
                  }}
                >
                  <X size={12} />
                </button>
              )}
            </div>

            <input
              ref={nameInputRef}
              id="customer-inline-name-input"
              type="text"
              className="form-input customer-modal-input cart-inline-cust-input"
              placeholder="Customer name"
              value={name}
              onChange={e => setName(e.target.value)}
              onKeyDown={e => {
                if (e.key === 'Enter') {
                  e.preventDefault();
                  handleSave(e);
                }
              }}
            />
          </div>

          {showAddress && (
            <input
              id="customer-inline-address-input"
              type="text"
              className="form-input customer-modal-input cart-inline-cust-input"
              placeholder="Street, flat, landmark"
              value={address}
              onChange={e => setAddress(e.target.value)}
              onKeyDown={e => {
                if (e.key === 'Enter') {
                  e.preventDefault();
                  handleSave(e);
                }
              }}
            />
          )}

          {showGstin && (
            <div style={{ position: 'relative' }}>
              <input
                id="customer-gstin-input"
                type="text"
                maxLength={15}
                className="form-input customer-modal-input cart-inline-cust-input"
                placeholder="GSTIN (e.g. 27AAAAA0000A1Z5)"
                value={gstin}
                onChange={e => setGstin(e.target.value.toUpperCase())}
                style={{ fontFamily: 'var(--font-mono)', paddingRight: 44 }}
              />
              <button
                type="button"
                onClick={() => { setGstin(''); setShowGstin(false); }}
                style={{
                  position: 'absolute',
                  right: 8,
                  top: '50%',
                  transform: 'translateY(-50%)',
                  background: 'none',
                  border: 'none',
                  color: 'var(--text-3)',
                  fontSize: 11,
                  fontWeight: 700,
                  cursor: 'pointer'
                }}
              >
                Hide
              </button>
            </div>
          )}

          {(!showAddress || !showGstin) && (
            <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap' }}>
              {!showAddress && (
                <button
                  type="button"
                  className="cart-inline-cust-toggle"
                  onClick={() => setShowAddress(true)}
                >
                  + Address
                </button>
              )}
              {!showGstin && (
                <button
                  type="button"
                  id="customer-add-gstin-toggle"
                  className="cart-inline-cust-toggle"
                  onClick={() => setShowGstin(true)}
                >
                  + GSTIN
                </button>
              )}
            </div>
          )}

          {(existingProfile || (isWaActive && cleanDigits.length >= 8)) && (
            <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 8, flexWrap: 'wrap', fontSize: 11.5 }}>
              {existingProfile && (
                <span style={{ display: 'inline-flex', alignItems: 'center', gap: 5, color: '#10b981', fontWeight: 700 }}>
                  <Award size={13} />
                  {existingProfile.points || 0} pts
                  {Number(existingProfile.khataBalance || 0) > 0 && (
                    <span style={{ color: '#f59e0b', marginLeft: 4 }}>
                      · Due ₹{Number(existingProfile.khataBalance).toFixed(0)}
                    </span>
                  )}
                </span>
              )}
              {isWaActive && cleanDigits.length >= 8 && (
                <span style={{ display: 'inline-flex', alignItems: 'center', gap: 4, color: 'var(--text-2)', marginLeft: 'auto' }}>
                  <MessageSquare size={12} style={{ color: '#25d366' }} /> WhatsApp → +{phone}
                </span>
              )}
            </div>
          )}

          <div style={{ display: 'flex', gap: 6, alignItems: 'center', marginTop: 2 }}>
            {customer && onDetach && (
              <button
                type="button"
                className="btn btn-secondary"
                onClick={() => {
                  onDetach();
                  toast.success('Customer removed from order');
                  onClose();
                }}
                style={{
                  height: 38,
                  width: 38,
                  padding: 0,
                  borderRadius: 10,
                  border: 'none',
                  color: '#ef4444',
                  background: 'rgba(239, 68, 68, 0.14)',
                  flexShrink: 0
                }}
                title="Remove customer"
              >
                <Trash2 size={15} />
              </button>
            )}

            <button
              type="button"
              className="btn btn-secondary"
              onClick={onClose}
              style={{ flex: 1, height: 38, borderRadius: 10, fontWeight: 700, fontSize: 12.5 }}
            >
              {t('cancel') || 'Cancel'}
            </button>

            {allowSkip && onSkip && (
              <button
                type="button"
                id="delivery-skip-customer-btn"
                className="btn btn-secondary"
                onClick={onSkip}
                style={{
                  flex: 1,
                  height: 38,
                  borderRadius: 10,
                  border: 'none',
                  fontWeight: 750,
                  fontSize: 12.5,
                  color: '#f59e0b',
                  background: 'rgba(245, 158, 11, 0.14)'
                }}
                title="Proceed without entering customer or address"
              >
                Skip →
              </button>
            )}

            <button
              type="submit"
              id="customer-inline-save-btn"
              disabled={isSaveDisabled}
              className="btn btn-primary"
              style={{
                flex: 1.4,
                height: 38,
                borderRadius: 10,
                border: 'none',
                fontWeight: 800,
                fontSize: 13,
                display: 'inline-flex',
                alignItems: 'center',
                justifyContent: 'center',
                gap: 5
              }}
            >
              <Check size={14} />
              {isSaving ? 'Saving...' : 'Save'}
            </button>
          </div>
        </form>
      </div>
    );
  }

  return (
    <div
      className="modal-backdrop"
      style={{
        position: 'fixed',
        inset: 0,
        zIndex: 9999,
        backgroundColor: 'rgba(0, 0, 0, 0.68)',
        backdropFilter: 'blur(8px)',
        display: 'flex',
        alignItems: 'center',
        justifyContent: 'center',
        padding: 16
      }}
      onClick={onClose}
    >
      <div
        className="modal-content animate-slide-up"
        style={{
          width: 'min(560px, 95vw)',
          maxWidth: 560,
          background: 'var(--color-bg-elevated, #1e2230)',
          borderRadius: 24,
          border: 'none',
          boxShadow: '0 25px 60px -15px rgba(0, 0, 0, 0.55)',
          overflow: 'hidden',
          display: 'flex',
          flexDirection: 'column'
        }}
        onClick={e => e.stopPropagation()}
      >
        {/* Header */}
        <div style={{
          padding: '18px 22px 10px',
          display: 'flex',
          alignItems: 'center',
          justifyContent: 'space-between'
        }}>
          <div style={{ display: 'flex', alignItems: 'center', gap: 12 }}>
            <div style={{
              width: 38,
              height: 38,
              borderRadius: 12,
              background: 'rgba(59, 130, 246, 0.16)',
              display: 'flex',
              alignItems: 'center',
              justifyContent: 'center',
              color: 'var(--color-primary, #3b82f6)'
            }}>
              <User size={20} />
            </div>
            <div>
              <h3 style={{ margin: 0, fontSize: 19, fontWeight: 800, color: 'var(--color-label, #ffffff)' }}>
                {customer ? 'Edit Customer' : 'Customer'}
              </h3>
            </div>
          </div>
          <button
            type="button"
            className="modal-close-touch"
            onClick={onClose}
            aria-label="Close customer modal"
          >
            <X size={20} strokeWidth={2.4} />
          </button>
        </div>

        {/* Body Form */}
        <form onSubmit={handleSave} style={{ padding: '12px 22px 20px', display: 'flex', flexDirection: 'column', gap: 16 }}>
          {/* Phone Field */}
          <div>
            <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', marginBottom: 6 }}>
              <label style={{ fontSize: 12.5, fontWeight: 650, color: 'var(--color-label-secondary, #94a3b8)' }}>
                Mobile
              </label>
              {isSearching ? (
                <span style={{ fontSize: 10.5, color: 'var(--color-label-tertiary, #94a3b8)' }}>Searching...</span>
              ) : isExisting === true ? (
                <span style={{
                  fontSize: 10,
                  fontWeight: 700,
                  color: '#10b981',
                  background: 'rgba(16, 185, 129, 0.12)',
                  padding: '2px 7px',
                  borderRadius: 4,
                  display: 'inline-flex',
                  alignItems: 'center',
                  gap: 3
                }}>
                  <Check size={10} /> Returning Customer
                </span>
              ) : isExisting === false ? (
                <span style={{
                  fontSize: 10,
                  fontWeight: 700,
                  color: '#3b82f6',
                  background: 'rgba(59, 130, 246, 0.12)',
                  padding: '2px 7px',
                  borderRadius: 4,
                  display: 'inline-flex',
                  alignItems: 'center',
                  gap: 3
                }}>
                  <Sparkles size={10} /> New Customer
                </span>
              ) : null}
            </div>

            <div style={{ position: 'relative' }}>
              <input
                ref={phoneInputRef}
                type="tel"
                className="form-input customer-modal-input"
                placeholder="10-digit mobile"
                value={phone}
                onChange={handlePhoneChange}
                onKeyDown={e => {
                  if (e.key === 'Enter') {
                    e.preventDefault();
                    if (!name.trim()) {
                      nameInputRef.current?.focus();
                    } else {
                      handleSave(e);
                    }
                  }
                }}
                style={{
                  width: '100%',
                  height: 54,
                  fontSize: 16,
                  fontWeight: 650,
                  padding: '0 44px 0 16px',
                  borderRadius: 14,
                  border: '1.5px solid var(--color-separator-opaque, #cbd5e1)',
                  background: isExisting === false
                    ? 'rgba(59, 130, 246, 0.12)'
                    : isExisting === true
                      ? 'rgba(16, 185, 129, 0.12)'
                      : 'var(--color-bg-secondary)'
                }}
              />
              {phone && (
                <button
                  type="button"
                  onClick={() => {
                    setPhone('');
                    setIsExisting(null);
                    setExistingProfile(null);
                    phoneInputRef.current?.focus();
                  }}
                  style={{
                    position: 'absolute',
                    right: 10,
                    top: '50%',
                    transform: 'translateY(-50%)',
                    width: 34,
                    height: 34,
                    borderRadius: '50%',
                    background: 'rgba(148, 163, 184, 0.18)',
                    border: 'none',
                    color: 'var(--color-label-secondary, #94a3b8)',
                    display: 'flex',
                    alignItems: 'center',
                    justifyContent: 'center',
                    cursor: 'pointer',
                    touchAction: 'manipulation'
                  }}
                >
                  <X size={15} />
                </button>
              )}
            </div>
          </div>

          {/* Customer Name Field */}
          <div>
            <label style={{ fontSize: 12.5, fontWeight: 650, color: 'var(--color-label-secondary, #94a3b8)', display: 'block', marginBottom: 6 }}>
              Name
            </label>
            <input
              ref={nameInputRef}
              type="text"
              className="form-input customer-modal-input"
              placeholder="Customer name"
              value={name}
              onChange={e => setName(e.target.value)}
              onKeyDown={e => {
                if (e.key === 'Enter') {
                  e.preventDefault();
                  handleSave(e);
                }
              }}
              style={{
                width: '100%',
                height: 54,
                fontSize: 16,
                padding: '0 16px',
                borderRadius: 14,
                border: '1.5px solid var(--color-separator-opaque, #cbd5e1)',
                background: 'var(--color-bg-secondary)'
              }}
            />
          </div>

          {/* Delivery Address Field */}
          <div>
            <label style={{ fontSize: 12.5, fontWeight: 650, color: 'var(--color-label-secondary, #94a3b8)', display: 'block', marginBottom: 6 }}>
              Address
            </label>
            <input
              type="text"
              className="form-input customer-modal-input"
              placeholder="Street, flat, landmark (optional)"
              value={address}
              onChange={e => setAddress(e.target.value)}
              onKeyDown={e => {
                if (e.key === 'Enter') {
                  e.preventDefault();
                  handleSave(e);
                }
              }}
              style={{
                width: '100%',
                height: 54,
                fontSize: 16,
                padding: '0 16px',
                borderRadius: 14,
                border: '1.5px solid var(--color-separator-opaque, #cbd5e1)',
                background: 'var(--color-bg-secondary)'
              }}
            />
          </div>

          {/* Optional B2B GSTIN */}
          <div>
            {!showGstin ? (
              <button
                type="button"
                id="customer-add-gstin-toggle"
                onClick={() => setShowGstin(true)}
                style={{
                  background: 'var(--color-bg-secondary)',
                  border: '1.5px solid var(--color-separator-opaque, #cbd5e1)',
                  color: 'var(--color-label-secondary, #64748b)',
                  borderRadius: 12,
                  height: 46,
                  padding: '0 16px',
                  fontSize: 13.5,
                  fontWeight: 700,
                  cursor: 'pointer',
                  width: '100%',
                  textAlign: 'left',
                  touchAction: 'manipulation'
                }}
              >
                + GSTIN
              </button>
            ) : (
              <div>
                <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 6 }}>
                  <label style={{ fontSize: 12, fontWeight: 600, color: 'var(--color-label, #ffffff)' }}>
                    Customer GSTIN (B2B)
                  </label>
                  <button
                    type="button"
                    onClick={() => { setGstin(''); setShowGstin(false); }}
                    style={{ background: 'none', border: 'none', color: 'var(--color-label-tertiary)', fontSize: 11, cursor: 'pointer' }}
                  >
                    Hide
                  </button>
                </div>
                <input
                  id="customer-gstin-input"
                  type="text"
                  maxLength={15}
                  className="form-input customer-modal-input"
                  placeholder="27AAAAA0000A1Z5"
                  value={gstin}
                  onChange={e => setGstin(e.target.value.toUpperCase())}
                  style={{ width: '100%', height: 54, fontSize: 16, padding: '0 16px', borderRadius: 14, border: '1.5px solid var(--color-separator-opaque, #cbd5e1)', background: 'var(--color-bg-secondary)', fontFamily: 'var(--font-mono)' }}
                />
              </div>
            )}
          </div>

          {/* Customer Profile Status & Loyalty Info */}
          {existingProfile && (
            <div style={{
              background: 'rgba(16, 185, 129, 0.08)',
              border: '1px solid rgba(16, 185, 129, 0.2)',
              borderRadius: 10,
              padding: '10px 14px',
              display: 'flex',
              alignItems: 'center',
              justifyContent: 'space-between',
              fontSize: 12
            }}>
              <span style={{ display: 'inline-flex', alignItems: 'center', gap: 6, color: '#10b981', fontWeight: 600 }}>
                <Award size={15} /> Loyalty Points
              </span>
              <span style={{ display: 'inline-flex', alignItems: 'center', gap: 10 }}>
                {Number(existingProfile.khataBalance || 0) > 0 && (
                  <strong style={{ fontSize: 12, color: '#f59e0b' }}>
                    Khata Due: ₹{Number(existingProfile.khataBalance).toFixed(0)}
                  </strong>
                )}
                <strong style={{ fontSize: 13, color: '#10b981' }}>
                  {existingProfile.points || 0} pts
                </strong>
              </span>
            </div>
          )}

          {/* WhatsApp E-Receipt Status Note (only shown once a number is typed) */}
          {isWaActive && phone.replace(/\D/g, '').length >= 8 && (
            <div style={{
              background: 'rgba(37, 211, 102, 0.08)',
              border: '1px solid rgba(37, 211, 102, 0.2)',
              borderRadius: 10,
              padding: '8px 12px',
              display: 'flex',
              alignItems: 'center',
              gap: 8,
              fontSize: 12,
              color: 'var(--color-label-secondary, #94a3b8)'
            }}>
              <MessageSquare size={14} style={{ color: '#25d366', flexShrink: 0 }} />
              <span>WhatsApp receipt → <strong>+{phone}</strong></span>
            </div>
          )}

          {/* Footer Actions */}
          <div style={{ display: 'flex', gap: 10, marginTop: 4, alignItems: 'center' }}>
            {customer && onDetach && (
              <button
                type="button"
                className="btn btn-secondary"
                onClick={() => {
                  onDetach();
                  toast.success('Customer removed from order');
                  onClose();
                }}
                style={{
                  height: 54,
                  width: 54,
                  padding: 0,
                  borderRadius: 14,
                  border: 'none',
                  color: 'var(--color-red, #ef4444)',
                  background: 'rgba(239, 68, 68, 0.14)',
                  touchAction: 'manipulation'
                }}
                title="Detach customer"
              >
                <Trash2 size={18} />
              </button>
            )}

            <button
              type="button"
              className="btn btn-secondary"
              onClick={onClose}
              style={{ flex: 1, height: 54, borderRadius: 14, border: '1.5px solid var(--color-separator-opaque, #cbd5e1)', fontWeight: 700, fontSize: 15, touchAction: 'manipulation' }}
            >
              {t('cancel') || 'Cancel'}
            </button>

            {allowSkip && onSkip && (
              <button
                type="button"
                id="delivery-skip-customer-btn"
                className="btn btn-secondary"
                onClick={onSkip}
                style={{
                  flex: 1,
                  height: 54,
                  borderRadius: 14,
                  border: 'none',
                  fontWeight: 750,
                  fontSize: 15,
                  color: '#fbbf24',
                  background: 'rgba(245, 158, 11, 0.14)',
                  touchAction: 'manipulation'
                }}
                title="Proceed without entering customer or address"
              >
                Skip →
              </button>
            )}

            <button
              type="submit"
              disabled={isSaving || (phone.replace(/\D/g, '').length === 0 ? (!name.trim() && !address.trim()) : phone.replace(/\D/g, '').length < 8)}
              className="btn btn-primary"
              style={{
                flex: 1.4,
                height: 54,
                borderRadius: 14,
                border: 'none',
                fontWeight: 800,
                fontSize: 15.5,
                display: 'flex',
                alignItems: 'center',
                justifyContent: 'center',
                gap: 6,
                touchAction: 'manipulation'
              }}
            >
              <Check size={16} />
              {isSaving ? 'Saving...' : 'Save'}
            </button>
          </div>
        </form>
      </div>
    </div>
  );
}
