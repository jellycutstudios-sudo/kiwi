import { create } from 'zustand';
import { updateDoc, doc, serverTimestamp } from 'firebase/firestore';
import toast from 'react-hot-toast';
import { db } from '../firebase';
import { useAuthStore } from './authStore';
import { useOrderStore } from './orderStore';
import { useOfflineQueueStore } from './offlineQueueStore';
import { useSandboxStore } from './sandboxStore';
import { localSyncChannel } from '../utils/localSyncChannel';

const toDate = (ts) => {
  if (!ts) return new Date();
  if (typeof ts.toDate === 'function') return ts.toDate();
  if (typeof ts.seconds === 'number') return new Date(ts.seconds * 1000);
  return new Date(ts);
};

function buildFoodReadyAlertData(order, itemName, restaurantId = null, isSandbox = false) {
  return {
    timestamp: Date.now(),
    itemName,
    restaurantId: restaurantId || order?.restaurantId || useAuthStore.getState().restaurant?.id || null,
    isSandbox: Boolean(isSandbox),
    tableId: order?.tableId || null,
    tableName: order?.tableName || (order?.tableId ? `Table ${order.tableId}` : 'Takeaway'),
    waiterId: order?.assignedWaiterId || order?.waiterId || null,
    waiterName: order?.assignedWaiterName || order?.waiterName || order?.serverName || null,
    orderId: order?.id
  };
}

function buildKdsOrderUpdates(order, updatedItems, newStatus, alertItemName, restaurantId = null) {
  const isSandbox = Boolean(useSandboxStore.getState().enabled || order?.isSandbox || String(order?.id || '').startsWith('sandbox_'));
  const activeItems = updatedItems.filter(
    i => !i.skipKitchen && i.status !== 'cancelled' && i.status !== 'void' && i.prepState !== 'hold'
  );
  const hasPreparing = activeItems.some(i => i.status === 'preparing' || i.status === 'ready');
  const allReady = activeItems.length > 0 && activeItems.every(i => ['ready', 'served'].includes(i.status));
  const nowIso = new Date().toISOString();

  let overallStatus = order.status;
  const updates = { items: updatedItems, updatedAt: nowIso };

  if (newStatus === 'ready') {
    const alertData = buildFoodReadyAlertData(order, alertItemName, restaurantId, isSandbox);
    const triggerMode = useAuthStore.getState().restaurant?.notifications?.foodReadyTriggerMode || 'full_order';
    const shouldBroadcastReady = !isSandbox && (allReady || triggerMode === 'per_dish');
    if (allReady || triggerMode === 'per_dish') {
      updates.lastFoodReadyAlert = alertData;
    }
    if (shouldBroadcastReady) {
      localSyncChannel.broadcast('FOOD_READY_ALERT', alertData);
    }
  }

  if (newStatus === 'preparing' && ['pending', 'accepted', 'ready'].includes(order.status)) {
    overallStatus = 'preparing';
    updates.status = 'preparing';
    updates.readyAt = null;
    updates.prepStartedAt = order.prepStartedAt || nowIso;
  }

  if (allReady) {
    overallStatus = 'ready';
    updates.status = 'ready';
    updates.readyAt = (order.status === 'ready' && order.readyAt) ? order.readyAt : nowIso;
    updates.prepCompletedAt = nowIso;

    const startTime = order.prepStartedAt ? toDate(order.prepStartedAt) : (order.createdAt ? toDate(order.createdAt) : new Date());
    const durationSeconds = Math.floor((new Date() - startTime) / 1000);
    updates.prepDuration = !isNaN(durationSeconds) && durationSeconds >= 0 ? durationSeconds : 0;
  } else if (hasPreparing && ['pending', 'accepted', 'ready'].includes(overallStatus)) {
    overallStatus = 'preparing';
    updates.status = 'preparing';
    updates.readyAt = null;
    updates.prepStartedAt = order.prepStartedAt || nowIso;
  } else if (order.status === 'ready' && !allReady) {
    overallStatus = 'pending';
    updates.status = 'pending';
    updates.readyAt = null;
  }

  return { overallStatus, updates };
}

async function syncKdsOrderUpdate(restaurantId, order, overallStatus, updates) {
  const isSandbox = Boolean(useSandboxStore.getState().enabled || order?.isSandbox || String(order?.id || '').startsWith('sandbox_'));
  const localPatch = {
    ...updates,
    status: overallStatus
  };
  useOrderStore.getState().patchActiveOrder(order.id, localPatch);

  if (isSandbox) {
    useSandboxStore.getState().updateOrder(restaurantId, order.id, localPatch);
    localSyncChannel.broadcast('LOCAL_ORDER_UPDATED', {
      orderId: order.id,
      partial: localPatch,
      restaurantId,
      isSandbox: true
    });
    return { synced: true, isSandbox: true };
  }

  useOfflineQueueStore.getState().updateQueuedOrder(order.id, localPatch);

  try {
    const isOfflineOrder = typeof order.id === 'string' && order.id.startsWith('offline_');
    const isLocalOnly = Boolean(useAuthStore.getState().restaurant?.localStorageOnly);
    if (!isOfflineOrder && !isLocalOnly && typeof navigator !== 'undefined' && navigator.onLine) {
      await useAuthStore.getState().ensureAnonymousAuth();
      const firestoreUpdates = { ...updates, status: overallStatus };
      if (updates.prepStartedAt && !order.prepStartedAt) firestoreUpdates.prepStartedAt = serverTimestamp();
      if (updates.prepCompletedAt) firestoreUpdates.prepCompletedAt = serverTimestamp();
      await updateDoc(doc(db, 'restaurants', restaurantId, 'orders', order.id), firestoreUpdates);
    }
    return { synced: true };
  } catch (e) {
    const errMsg = e?.message || 'Cloud sync failed';
    console.warn('[useKdsStore] KDS cloud sync deferred:', errMsg);
    const isPermissionOrInvalid = /permission|insufficient|invalid-argument|not-found/i.test(errMsg);
    if (isPermissionOrInvalid) {
      // Revert optimistic local flip so KDS doesn't silently diverge from POS/Firestore
      useOrderStore.setState(s => ({
        activeOrders: (s.activeOrders || []).map(o => o.id === order.id ? order : o)
      }));
      if (typeof toast?.error === 'function') {
        toast.error(`KDS update rejected: ${errMsg}`, { id: `kds-sync-err-${order.id}`, duration: 4500 });
      }
    } else if (typeof toast?.error === 'function') {
      toast.error('KDS update not synced yet — check connection', { id: `kds-sync-offline-${order.id}`, duration: 3500 });
    }
    return { synced: false, error: errMsg, reverted: isPermissionOrInvalid };
  }
}

export const useKdsStore = create(() => ({
  updateKDSItemStatus: async (restaurantId, order, itemIndex, newStatus) => {
    const updatedItems = (order?.items || []).map((item, idx) => {
      if (idx === itemIndex) {
        const isImmutable = Boolean(item.skipKitchen) || item.status === 'cancelled' || item.status === 'void' || item.status === 'served' || item.prepState === 'hold';
        if (isImmutable) return item;
        return {
          ...item,
          status: newStatus,
          ...(newStatus === 'ready' ? { readyAt: item.readyAt || new Date().toISOString(), isAddon: false } : {})
        };
      }
      return item;
    });

    const { overallStatus, updates } = buildKdsOrderUpdates(
      order,
      updatedItems,
      newStatus,
      order?.items?.[itemIndex]?.name || 'Dish',
      restaurantId
    );
    await syncKdsOrderUpdate(restaurantId, order, overallStatus, updates);
    return { overallStatus, updates };
  },

  updateKDSStationStatus: async (restaurantId, order, stationName, newStatus) => {
    const normalizedTarget = stationName && stationName !== 'All'
      ? String(stationName).trim().toLowerCase()
      : null;
    const updatedItems = (order?.items || []).map(item => {
      const isImmutable = Boolean(item.skipKitchen) || item.status === 'cancelled' || item.status === 'void' || item.status === 'served' || item.prepState === 'hold';
      const itemStationNorm = String(item.station || 'Kitchen').trim().toLowerCase();
      if (!isImmutable && (!normalizedTarget || itemStationNorm === normalizedTarget)) {
        return {
          ...item,
          status: newStatus,
          ...(newStatus === 'ready' ? { readyAt: item.readyAt || new Date().toISOString(), isAddon: false } : {})
        };
      }
      return item;
    });

    const { overallStatus, updates } = buildKdsOrderUpdates(
      order,
      updatedItems,
      newStatus,
      stationName === 'All' ? 'Entire Order' : `${stationName} Dishes`,
      restaurantId
    );
    await syncKdsOrderUpdate(restaurantId, order, overallStatus, updates);
    return { overallStatus, updates };
  },

  ringWaiterForOrder: async (restaurantId, order, customItemName = null) => {
    const isSandbox = Boolean(useSandboxStore.getState().enabled || order?.isSandbox || String(order?.id || '').startsWith('sandbox_'));
    const alertData = buildFoodReadyAlertData(
      order,
      customItemName || (order?.items || []).filter(i => i.status === 'ready').map(i => i.name).join(', ') || 'Food Plated at Pass',
      restaurantId,
      isSandbox
    );
    useOrderStore.getState().patchActiveOrder(order.id, { lastFoodReadyAlert: alertData });

    if (isSandbox) {
      useSandboxStore.getState().updateOrder(restaurantId, order.id, { lastFoodReadyAlert: alertData });
      return;
    }

    localSyncChannel.broadcast('FOOD_READY_ALERT', alertData);

    try {
      const isOfflineOrder = typeof order.id === 'string' && order.id.startsWith('offline_');
      const isLocalOnly = Boolean(useAuthStore.getState().restaurant?.localStorageOnly);
      if (order.id && !isOfflineOrder && !isLocalOnly && typeof navigator !== 'undefined' && navigator.onLine) {
        await useAuthStore.getState().ensureAnonymousAuth();
        await updateDoc(doc(db, 'restaurants', restaurantId, 'orders', order.id), {
          lastFoodReadyAlert: alertData
        });
      }
    } catch (e) {
      console.warn('[useKdsStore] ringWaiterForOrder cloud sync deferred:', e?.message);
    }
  }
}));
