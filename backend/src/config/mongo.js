import { MongoClient } from 'mongodb';
import env from './env.js';

if (!env.MONGODB_URI) {
  throw new Error('MONGODB_URI manquant dans le fichier .env à la racine du projet');
}

const client = new MongoClient(env.MONGODB_URI, {
  tls: true,
  serverSelectionTimeoutMS: 10000,
  // Options de résilience
  maxPoolSize: 10,
  minPoolSize: 1,
  retryWrites: true,
  retryReads: true,
});

let connected = false;
let reconnecting = false;

function setupEventHandlers() {
  client.on('close', () => {
    if (connected) {
      console.warn('[mongo] Connexion fermée, tentative de reconnexion...');
      connected = false;
      scheduleReconnect();
    }
  });

  client.on('error', (err) => {
    console.error('[mongo] Erreur client:', err.message);
  });

  client.on('topologyClosed', () => {
    if (connected) {
      console.warn('[mongo] Topologie fermée, tentative de reconnexion...');
      connected = false;
      scheduleReconnect();
    }
  });
}

function scheduleReconnect() {
  if (reconnecting) return;
  reconnecting = true;
  const delay = 5000;
  setTimeout(async () => {
    reconnecting = false;
    try {
      await connect();
    } catch (err) {
      console.error('[mongo] Reconnection failed:', err.message);
      scheduleReconnect(); // retry
    }
  }, delay);
}

async function connect() {
  if (connected) return client.db(env.MONGODB_DB_NAME);

  await client.connect();
  connected = true;

  const database = client.db(env.MONGODB_DB_NAME);

  const existing = await database.listCollections({ name: 'telemetry_logs' }).toArray();
  if (existing.length === 0) {
    await database.createCollection('telemetry_logs', {
      timeseries: {
        timeField: 'timestamp',
        metaField: 'batchId',
        granularity: 'seconds'
      }
    });
  }

  await database.collection('telemetry_hourly').createIndex(
    { batchId: 1, hourBucket: 1 },
    { unique: true }
  );
  await database.collection('alert_events').createIndex({ batchId: 1, timestamp: -1 });
  console.log(`[mongo] Connecté à MongoDB Atlas (${env.MONGODB_DB_NAME})`);

  return database;
}

async function close() {
  if (connected) {
    await client.close();
    connected = false;
  }
}

const db = {
  connect,
  close,
  get client() {
    return client;
  },
  collection(name) {
    return client.db(env.MONGODB_DB_NAME).collection(name);
  },
  isConnected: () => connected,
};

setupEventHandlers();

export { client, db, connect, close };
export default db;
