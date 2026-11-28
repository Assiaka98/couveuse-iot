/**
 * @file backend/src/sockets/liveStream.js
 * @desc Canal temps réel WebSocket (Sangué — Incubateur Connecté & IHM Nextion NX3224T024).
 * - Gestion de la connexion / reconnexion des clients WebSocket
 * - Relais bidirectionnel des messages (Web <-> supervision / Nextion)
 * - Émission d'événements temps réel : telemetry, alert, sync, export_ready
 */

export const WS_EVENT_TYPES = Object.freeze({
  TELEMETRY: 'telemetry',
  ALERT: 'alert',
  SYNC: 'sync',
  EXPORT_READY: 'export_ready',
});

let liveEmitter = null;

export function setLiveEmitter(emitter) {
  liveEmitter = typeof emitter === 'function' ? emitter : null;
}

export function emitLive(type, payload = {}) {
  if (typeof liveEmitter === 'function') {
    try {
      liveEmitter(type, payload);
    } catch (err) {
      console.error('[liveStream] émission d\'événement échouée', err?.message);
    }
  }
}

export function buildLiveEvent(type, payload = {}) {
  const event = { type };
  if (payload && typeof payload === 'object') {
    for (const [key, value] of Object.entries(payload)) {
      if (key === 'type') continue;
      event[key] = value;
    }
  }
  return event;
}

export function emitLiveEvent(clients, type, payload = {}) {
  const data = JSON.stringify(buildLiveEvent(type, payload));
  for (const client of clients) {
    if (client.readyState === 1) client.send(data);
  }
  return data;
}

/**
 * Contrôleur du serveur WebSocket : push vers le client principal,
 * relais entre clients et émission d'événements.
 */
export function createLiveSocketController({ wss, clients, holder }) {
  function pushLive(payload) {
    const socket = holder && holder.socket;
    if (socket && socket.readyState === 1) {
      socket.send(JSON.stringify(payload));
    }
  }

  function setWsHolder(socket) {
    if (!socket || socket.readyState !== 1) return;
    holder.socket = socket;
    clients.add(socket);

    socket.on('message', (raw) => {
      let data;
      try {
        data = JSON.parse(String(raw));
      } catch {
        return;
      }
      for (const other of clients) {
        if (other !== socket && other.readyState === 1) {
          other.send(JSON.stringify(data));
        }
      }
    });

    socket.on('close', () => {
      clients.delete(socket);
      if (holder.socket === socket) holder.socket = null;
    });
  }

  function broadcast(type, payload = {}) {
    return emitLiveEvent(clients, type, payload);
  }

  function handleConnection(ws) {
    setWsHolder(ws);
  }

  return { pushLive, setWsHolder, broadcast, handleConnection, clients, holder };
}

export default {
  WS_EVENT_TYPES,
  setLiveEmitter,
  emitLive,
  buildLiveEvent,
  emitLiveEvent,
  createLiveSocketController,
};
