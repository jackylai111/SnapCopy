import { deleteCapture, getCapture } from '../shared/capture-db';
import { getSavedImageSearchEngine, getSavedTheme } from '../shared/storage';
import {
  getImageSearchEngineSpec,
  prepareImageForSearch,
  submitImageToSearchEngine,
} from '../viewer/image-search';

const statusEl = document.getElementById('status') as HTMLElement;
const statusLabel = document.getElementById('status-label') as HTMLElement | null;
const errorEl = document.getElementById('error') as HTMLElement;

function showError(message: string): void {
  statusEl.hidden = true;
  errorEl.textContent = message;
  errorEl.hidden = false;
}

async function run(): Promise<void> {
  const id = new URLSearchParams(window.location.search).get('id');
  if (!id) {
    showError('Missing capture reference for image search upload.');
    return;
  }

  try {
    const engine = await getSavedImageSearchEngine();
    const spec = getImageSearchEngineSpec(engine);
    document.title = `${spec.name} — SnapCopy`;
    if (statusLabel) {
      statusLabel.textContent = `Searching with ${spec.name}…`;
    }

    const record = await getCapture(id);
    if (!record) {
      showError('Capture not found or expired from temporary storage.');
      return;
    }
    const prepared = await prepareImageForSearch(record.blob, record.width, record.height, engine);
    await deleteCapture(id).catch(() => {});
    submitImageToSearchEngine(engine, prepared, navigator.language, '_self');
  } catch (err) {
    showError(err instanceof Error ? err.message : 'Unable to upload image for search.');
  }
}

void getSavedTheme()
  .then((saved) => {
    if (saved) document.documentElement.dataset.theme = saved;
  })
  .catch(() => {});

void run();
