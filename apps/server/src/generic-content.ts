/** @file Admits shared art and templates and limits examples to subjects explicitly named in standalone requests. */

import { createHash } from 'node:crypto';
import { cacheStore, type CacheStore } from './hosting/storage';
import { MAX_TILES, generatedBoardSchema, resolvedPictureSchema, type GeneratedBoard, type ProposalRequest, type ResolvedPicture } from '@little-say/core';
import { canonicalPictureConcept, genericConcept, genericConcepts, genericWords, type GenericConcept } from './generic-concepts';

/** Bump when cache/schema or semantic-approval rules invalidate previously admitted records. */
const pictureVersion = 1;
// Older templates replaced the proposed emoji and its assessment. Keep the independently reviewed media cache.
const templateVersion = 2;
const recordVersion = (name: string) => name.startsWith('template-') ? templateVersion : pictureVersion;
const singleEmoji = new RegExp('^\\p{RGI_Emoji}$', 'v');
const digest = (value: unknown) => createHash('sha256').update(JSON.stringify(value)).digest('hex');
type Template = { key: string; terms: string[]; board: GeneratedBoard; pictures: { index: number; picture: ResolvedPicture }[] };
const subjectNames = genericConcepts.flatMap(item => item.aliases.map(alias => ({ id: item.id, words: alias.split(' ') })))
  .sort((a, b) => b.words.length - a.words.length);
const genericTokens = new Set(subjectNames.flatMap(name => name.words));
// This is an admission vocabulary for identical public requests. Topic words and counts never
// choose board content or identify artwork. Keep private or unreviewed wording out of template keys.
const requestWords = new Set([
  ...genericTokens,
  ...'a an the make create board soundboard with of for tiles cards tile card exactly including and please in english'.split(' '),
  ...'animals animal farm food snack household object objects routines routine construction vehicles vehicle'.split(' '),
  ...'one two three four five six seven eight nine ten eleven twelve thirteen fourteen fifteen sixteen seventeen eighteen nineteen twenty'.split(' '),
  ...Array.from({ length: MAX_TILES }, (_, i) => String(i + 1)),
]);

// Consume each name once, longest first. A noun inside a named action does not request a second subject.
function namedSubjects(prompt: string) {
  const tokens = genericWords(prompt).split(/[^\p{L}\p{N}]+/u);
  const subjects = new Set<string>();
  for (let i = 0; i < tokens.length; i++) {
    const name = subjectNames.find(({ words }) => words.every((word, j) => tokens[i + j] === word));
    if (name) {
      subjects.add(name.id);
      i += name.words.length - 1;
    }
  }
  return subjects;
}

/** Stores approved records independently of accounts; malformed or older cache entries are ignored. */
export class GenericContent {
  private templates = new Map<string, Template>();
  private pictures = new Map<string, ResolvedPicture>();
  private loadedPictures = new Set<string>();
  private ready: Promise<void>;
  private storage: CacheStore;
  /** Initialize a dedicated cache directory; never scan account backups or legacy picture jobs. */
  constructor(directory: string | CacheStore) { this.storage = cacheStore(directory); this.ready = this.storage.shared ? Promise.resolve() : this.restore(); }
  private async restore() {
    const names = (await this.storage.list()).filter(name => /^(template|picture)-[a-f0-9]{64}\.json$/.test(name));
    this.admit(await this.storage.readRecords(names));
  }
  private admit(records: Map<string, Buffer>) {
    for (const [name, bytes] of records) {
      try {
        const data = JSON.parse(bytes.toString());
        if (data.version !== recordVersion(name)) continue;
        if (name.startsWith('template-')) {
          const board = this.sanitize(generatedBoardSchema.parse(data.board));
          if (board && /^[a-f0-9]{64}$/.test(data.key) && name === `template-${data.key}.json` && Array.isArray(data.terms) && data.terms.every((term: unknown) => typeof term === 'string' && genericTokens.has(term))) {
            const pictures: Template['pictures'] = [];
            for (const entry of data.pictures ?? []) {
              const picture = resolvedPictureSchema.parse(entry.picture);
              if (!Number.isInteger(entry.index) || entry.index < 0 || entry.index >= board.tiles.length || pictures.some(value => value.index === entry.index)) throw new Error('Invalid template picture reference.');
              pictures.push({ index: entry.index, picture });
            }
            this.templates.set(data.key, { key: data.key, terms: data.terms, board, pictures });
          }
        } else if (name === `picture-${data.key}.json` && genericConcepts.some(item => this.pictureKey(item) === data.key)) this.pictures.set(data.key, resolvedPictureSchema.parse(data.picture));
      } catch { /* Corruption is a cache miss, never permission to publish raw data. */ }
    }
  }
  private async write(name: string, value: unknown) {
    await this.storage.write(name, JSON.stringify({ version: recordVersion(name), ...value as object }));
  }
  private requestKey(request: ProposalRequest): string | undefined {
    if (request.board || request.conversation?.draft || request.conversation?.history.length) return undefined;
    // A closed vocabulary admits generic English requests only. Other requests still draft normally.
    const words = genericWords(request.prompt).replace(/[.,!?:;]/g, '').split(/[\s-]+/);
    if (words.some(word => !requestWords.has(word))) return undefined;
    return digest({ version: templateVersion, prompt: genericWords(request.prompt), languages: request.languageProfile ?? null, pictures: request.picturePolicy ?? null });
  }
  /**
   * Check each label and spoken variant in its own language. An emoji must be a single standardized
   * sequence with no additional text. Rebuild titles and search metadata from admitted vocabulary.
   * Model vocabulary and client flags alone cannot authorize cross-user reuse.
   */
  private sanitize(board: GeneratedBoard): GeneratedBoard | undefined {
    if (board.needsClarification || !board.tiles.length) return undefined;
    const reusableLanguage = (language: string) => /^[a-z]{2,3}(?:-[A-Z][a-z]{3})?(?:-[A-Z]{2})?$/.test(language);
    if (board.playLanguages?.some(language => !reusableLanguage(language))) return undefined;
    const tiles = [];
    for (const tile of board.tiles) {
      const item = tile.pictureConcept && genericConcept(tile.pictureConcept, tile.pictureOptions?.instruction);
      if (!item || tile.existingId || tile.replacePicture || tile.pictureOptions?.locked || !singleEmoji.test(tile.emoji)) return undefined;
      const validWord = (word: string, language: string) => {
        const normalized = genericWords(word);
        const [locale] = language.split('-');
        return (locale === 'en' && item.aliases.includes(normalized)) || item.labels?.[locale]?.includes(normalized);
      };
      if (!reusableLanguage(tile.language) || !validWord(tile.label, tile.language) || !validWord(tile.speech, tile.language) || tile.translations?.some(value => !reusableLanguage(value.language) || !validWord(value.label, value.language) || !validWord(value.speech, value.language))) return undefined;
      tiles.push({
        ...tile, existingId: null,
        pictureConcept: { ...canonicalPictureConcept(item), emojiAccurate: tile.pictureConcept!.emojiAccurate },
        pictureOptions: { locked: false, instruction: '', ...(tile.pictureOptions?.mode ? { mode: tile.pictureOptions.mode } : {}) },
      });
    }
    return { ...board, title: tiles.slice(0, 3).map(tile => tile.label).join(', ').slice(0, 100), explanation: 'Your board is ready to review.', tiles };
  }
  private pictureKey(item: GenericConcept) { return digest({ version: pictureVersion, concept: item.id, features: item.features, style: 'color' }); }
  /** Prime the distinct canonical pictures used by one draft with one hosted metadata query. */
  async loadPictures(board: GeneratedBoard) {
    if (!this.storage.shared) return;
    const names = new Set<string>();
    for (const tile of board.tiles) {
      const item = tile.pictureConcept && genericConcept(tile.pictureConcept, tile.pictureOptions?.instruction);
      if (!item) continue;
      const key = this.pictureKey(item);
      if (!this.pictures.has(key)) names.add(`picture-${key}.json`);
    }
    this.admit(await this.storage.readRecords([...names]));
    for (const name of names) this.loadedPictures.add(name);
  }
  /** Read the reviewed color picture for one canonical concept. */
  async picture(item: GenericConcept): Promise<ResolvedPicture | undefined> {
    await this.ready;
    const key = this.pictureKey(item), name = `picture-${key}.json`;
    if (this.storage.shared && !this.pictures.has(key) && !this.loadedPictures.has(name)) {
      this.admit(await this.storage.readRecords([name]));
      this.loadedPictures.add(name);
    }
    return this.pictures.get(key);
  }
  /** Publish only a validated canonical asset; descriptions are reconstructed without private context. */
  async rememberPicture(item: GenericConcept, raw: ResolvedPicture): Promise<void> {
    await this.ready;
    if (raw.kind === 'unresolved') return;
    const picture = raw.kind === 'generated' ? { ...raw, description: item.id } : raw;
    const key = this.pictureKey(item);
    await this.write(`picture-${key}.json`, { key, picture }); this.pictures.set(key, picture);
  }
  /**
   * Return a detached template only for an eligible initial request with the same normalized prompt,
   * language profile and picture settings. Conversation edits cannot take this shortcut.
   */
  async exact(request: ProposalRequest): Promise<Pick<Template, 'board' | 'pictures'> | undefined> {
    await this.ready; const key = this.requestKey(request);
    if (key && this.storage.shared) this.admit(await this.storage.readRecords([`template-${key}.json`]));
    const template = key && this.templates.get(key);
    return template ? structuredClone({ board: template.board, pictures: template.pictures }) : undefined;
  }
  /** Offer examples only when the parent named every pictured subject. A shared word alone is insufficient. */
  async related(request: ProposalRequest): Promise<GeneratedBoard[]> {
    await this.ready;
    if (!this.requestKey(request)) return [];
    const subjects = namedSubjects(request.prompt);
    if (!subjects.size) return [];
    if (this.storage.relatedTemplates) {
      const terms = new Set([...subjects].flatMap(id => id.split(' ')));
      this.admit(await this.storage.relatedTemplates([...terms]));
    }
    return [...this.templates.values()]
      .filter(item => item.board.tiles.every(tile => subjects.has(tile.pictureConcept!.description)))
      .sort((a, b) => b.terms.length - a.terms.length || a.key.localeCompare(b.key))
      .slice(0, 3).map(item => structuredClone(item.board));
  }
  /** Remember a newly completed generic board, without persisting the original prompt, title, or ownership. */
  async remember(request: ProposalRequest, proposal: GeneratedBoard): Promise<void> {
    await this.ready; const key = this.requestKey(request); const board = this.sanitize(proposal);
    if (!key || !board) return;
    const terms = [...new Set(board.tiles.flatMap(tile => genericWords(tile.pictureConcept!.description).split(' ')).filter(term => genericTokens.has(term)))];
    const pictures: Template['pictures'] = [];
    for (const [index, tile] of board.tiles.entries()) {
      const item = genericConcept(tile.pictureConcept!)!;
      const mode = tile.pictureOptions?.mode ?? board.picturePolicy?.mode ?? 'auto';
      const picture = await this.picture(item);
      if (picture && picture.kind !== 'unresolved' && mode !== 'emoji' && (mode !== 'library' || picture.kind === 'library') && (mode !== 'generated' || picture.kind === 'generated')) pictures.push({ index, picture });
    }
    const record = { key, terms, board, pictures }; await this.write(`template-${key}.json`, record); this.templates.set(key, record);
  }
}
