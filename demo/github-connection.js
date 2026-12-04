import { FolderChoiceRequired, normalizeConfig } from './github-sync.js';

// Install once at startup; selecting/canceling never removes these handlers.
export function bindReportPicker({ useButton, cancelButton, select, flow, isBusy, onCancel }) {
  useButton.addEventListener('click', event => {
    event.preventDefault();
    if (!isBusy()) flow.select(select.value);
  });
  cancelButton.addEventListener('click', event => {
    event.preventDefault();
    if (!isBusy()) { flow.cancelChoice(); onCancel(); }
  });
}

// Choosing a report is a separate UI action, not a promise held open while the
// entire editor is busy. The candidate and its credential stay only in memory.
export class GitHubConnection {
  constructor({ createClient, onOpen, onChoice = () => {}, onBusy = () => {}, onError = () => {} }) {
    Object.assign(this, { createClient, onOpen, onChoice, onBusy, onError });
    this.pending = null; this.running = false;
  }
  cancelChoice() {
    this.pending?.client.close(); this.pending = null; this.onChoice(null);
  }
  async connect(config, token) {
    if (this.running) return { skipped: true };
    this.cancelChoice();
    let client;
    try { client = this.createClient(config, token); }
    catch (error) { this.onError(error); return { error }; }
    return this.perform(client, async () => {
      try { await client.resolveFolder(); }
      catch (error) {
        if (!(error instanceof FolderChoiceRequired)) throw error;
        this.pending = { client, folders: [...error.folders] };
        this.onChoice(this.pending.folders);
        return { needsChoice: true };
      }
      await this.onOpen(client); return { connected: true };
    });
  }
  async select(folder) {
    if (this.running || !this.pending) return { skipped: true };
    const pending = this.pending;
    if (!pending.folders.includes(folder)) {
      const error = Error('Chọn một báo cáo trong danh sách của repo.'); this.onError(error); return { error };
    }
    this.pending = null; this.onChoice(null);
    return this.perform(pending.client, async () => {
      pending.client.config = normalizeConfig({ ...pending.client.config, folder });
      await this.onOpen(pending.client); return { connected: true };
    });
  }
  async perform(client, work) {
    this.running = true;
    try { this.onBusy(true); return await work(); }
    catch (error) {
      if (this.pending?.client === client) this.cancelChoice();
      client.close(); this.onError(error, client); return { error };
    } finally { this.running = false; this.onBusy(false); }
  }
}
