const DATABASE_NAME = "svi-mali-audio-v1";
const STORE_NAME = "audio-files";

let databasePromise = null;

/**
 * Enregistre un fichier audio. Le contenu est réenregistré sous le type MIME validé
 * (`mimeType`) : le type déclaré par le fichier d’origine (par ex. text/html pour un
 * fichier renommé) n’est jamais conservé, ce qui empêche l’ouverture du blob comme page web.
 */
export async function saveAudioFile(file, mimeType) {
  if (typeof mimeType !== "string" || !mimeType.startsWith("audio/")) {
    throw new TypeError("Type audio validé manquant.");
  }
  const record = {
    id: createId(),
    blob: new Blob([file], { type: mimeType }),
    fileName: file.name,
    mimeType,
    size: file.size,
    uploadedAt: new Date().toISOString(),
  };
  await withStore("readwrite", (store) => store.put(record));
  return {
    blob: record.blob,
    id: record.id,
    fileName: record.fileName,
    mimeType: record.mimeType,
    size: record.size,
    uploadedAt: record.uploadedAt,
  };
}

export function getAudioFile(id) {
  return withStore("readonly", (store) => store.get(id));
}

export function listAudioFileIds() {
  return withStore("readonly", (store) => store.getAllKeys());
}

export function deleteAudioFile(id) {
  return withStore("readwrite", (store) => store.delete(id));
}

export function clearAudioFiles() {
  return withStore("readwrite", (store) => store.clear());
}

function withStore(mode, action) {
  if (!globalThis.indexedDB) {
    return Promise.reject(new Error("Le stockage audio local n’est pas disponible dans ce navigateur."));
  }
  return openDatabase().then((database) => new Promise((resolve, reject) => {
    const transaction = database.transaction(STORE_NAME, mode);
    const request = action(transaction.objectStore(STORE_NAME));
    let result;
    request.onsuccess = () => { result = request.result; };
    request.onerror = () => reject(request.error ?? new Error("Échec du stockage du fichier audio."));
    transaction.oncomplete = () => resolve(result);
    transaction.onabort = () => reject(transaction.error ?? new Error("Le stockage audio a été interrompu."));
    transaction.onerror = () => reject(transaction.error ?? new Error("Le stockage audio a échoué."));
  }));
}

/** Une seule connexion est ouverte puis réutilisée, au lieu d’une connexion par opération. */
function openDatabase() {
  if (databasePromise) return databasePromise;
  databasePromise = new Promise((resolve, reject) => {
    const request = indexedDB.open(DATABASE_NAME, 1);
    request.onupgradeneeded = () => {
      request.result.createObjectStore(STORE_NAME, { keyPath: "id" });
    };
    request.onsuccess = () => {
      const database = request.result;
      database.onversionchange = () => {
        database.close();
        databasePromise = null;
      };
      database.onclose = () => { databasePromise = null; };
      resolve(database);
    };
    request.onblocked = () => {
      databasePromise = null;
      reject(new Error("La bibliothèque audio est bloquée par un autre onglet. Fermez-le puis réessayez."));
    };
    request.onerror = () => {
      databasePromise = null;
      reject(request.error ?? new Error("Impossible d’ouvrir la bibliothèque audio locale."));
    };
  });
  return databasePromise;
}

function createId() {
  if (!globalThis.crypto?.randomUUID) {
    throw new Error("La création sécurisée d’identifiants n’est pas prise en charge par ce navigateur.");
  }
  return globalThis.crypto.randomUUID();
}
