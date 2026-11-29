import { create } from 'zustand';
import { updateDoc, doc, serverTimestamp } from 'firebase/firestore';
import { db } from '../firebase';
import { useAuthStore } from './authStore';
import { useOrderStore } from './orderStore';
import { useOfflineQueueStore } from './offlineQueueStore';
import { localSyncChannel } from '../utils/localSyncChannel';

const toDate = (ts) => {
  if (!ts) return new Date();
  if (typeof ts.toDate === 'function') return ts.toDate();
  return new Date(ts);
};

function buildKdsOrderUpdates(order, updatedItems, newStatus, alertItemName) {
  const activeItems = updatedItems.filter(
    i => i.status !== 'cancelled' && i.status !== 'void' && i.prepState !== 'hold'
  );
  const hasPreparing = activeItems.some(i => i.status === 'preparing' || i.status === 'ready');
  const allReady = activeItems.length > 0 && activeItems.every(i => ['ready', 'served'].includes(i.status));

  let overallStatus = order.status;
  const updates = { items: updatedItems };

  if (newStatus === 'ready') {
    const alertData = {
      timestamp: Date.now(),
      itemName: alertItemName,
      tableId: order?.tableId || null,
      tableName: order?.tableName || (order?.tableId ? `Table ${order.tableId}` : 'Takeaway'),
      waiterId: order?.waiterId || null,
      waiterName: order?.waiterName || order?.serverName || null,
      orderId: order?.id
    };
    updates.lastFoodReadyAlert = alertData;
    localSyncChannel.broadcast('FOOD_READY_ALERT', alertData);
  }

  if (newStatus === 'preparing' && (order.status === 'pending' || order.status === 'ready')) {
    overallStatus = 'preparing';
    updates.status = 'preparing';
    updates.prepStartedAt = order.prepStartedAt || new Date().toISOString();
  }

  if (allReady) {
    overallStatus = 'ready';
    updates.status = 'ready';
    updates.prepCompletedAt = new Date().toISOString();

    const startTime = order.prepStartedAt ? toDate(order.prepStartedAt) : (order.createdAt ? toDate(order.createdAt) : new Date());
    const durationSeconds = Math.floor((new Date() - startTime) / 1000);
    updates.prepDuration = !isNaN(durationSeconds) && durationSeconds >= 0 ? durationSeconds : 0;
  } else if (hasPreparing && (overallStatus === 'pending' || overallStatus === 'ready')) {
    overallStatus = 'preparing';
    updates.status = 'preparing';
    updates.prepStartedAt = order.prepStartedAt || new Date().toISOString();
  }

  return { overallStatus, updates };
}

async function syncKdsOrderUpdate(restaurantId, order, overallStatus, updates) {
  useOrderStore.getState().patchActiveOrder(order.id, {
    ...updates,
    status: overallStatus
  });
  useOfflineQueueStore.getState().updateQueuedOrder(order.id, {
    ...updates,
    status: overallStatus
  });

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
  } catch (e) {
    console.warn('[useKdsStore] KDS cloud sync deferred:', e?.message);
  }
}

export const useKdsStore = create(() => ({
  updateKDSItemStatus: async (restaurantId, order, itemIndex, newStatus) => {
    const updatedItems = (order?.items || []).map((item, idx) => {
      if (idx === itemIndex) {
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
      order?.items?.[itemIndex]?.name || 'Dish'
    );
    await syncKdsOrderUpdate(restaurantId, order, overallStatus, updates);
  },

  updateKDSStationStatus: async (restaurantId, order, stationName, newStatus) => {
    const updatedItems = (order?.items || []).map(item => {
      const isImmutable = item.status === 'cancelled' || item.status === 'void' || item.status === 'served' || item.prepState === 'hold';
      if (!isImmutable && (stationName === 'All' || item.station === stationName)) {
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
      stationName === 'All' ? 'Entire Order' : `${stationName} Dishes`
    );
    await syncKdsOrderUpdate(restaurantId, order, overallStatus, updates);
  },

  ringWaiterForOrder: async (restaurantId, order, customItemName = null) => {
    const alertData = {
      timestamp: Date.now(),
      itemName: customItemName || (order?.items || []).filter(i => i.status === 'ready').map(i => i.name).join(', ') || 'Food Plated at Pass',
      tableId: order?.tableId || null,
      tableName: order?.tableName || (order?.tableId ? `Table ${order.tableId}` : 'Takeaway'),
      waiterId: order?.waiterId || null,
      waiterName: order?.waiterName || order?.serverName || null,
      orderId: order?.id
    };
    useOrderStore.getState().patchActiveOrder(order.id, { lastFoodReadyAlert: alertData });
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
