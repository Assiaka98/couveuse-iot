import { MongoClient } from 'mongodb';
import env from './env.js';

if (!env.MONGODB_URI) {
  throw new Error('MONGODB_URI manquant dans le fichier .env à la racine du projet');
}

const client = new MongoClient(env.MONGODB_URI, {
  tls: true,
  serverSelectionTimeoutMS: 10000
});

let connected = false;

async function connect() {
  if (!connected) {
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
  }
  return client.db(env.MONGODB_DB_NAME);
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
  }
};

export { client, db, connect, close };
export default db;
