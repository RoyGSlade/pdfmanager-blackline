// Central Editor Context & Command State Machine
import React, { createContext, useContext, useState, useEffect, useCallback, useRef } from 'react';
import {
  ProjectState,
  WorkbenchMode,
  MarkupTool,
  FormTool,
  SourceDocument,
  PageNode,
  OverlayObject,
  HistoryEntry,
  SavedSignature,
  SearchMatch,
  FieldMark,
  ArmedStamp,
} from '../types';
import { inspectPdfDocument, DocumentInspection } from '../engine/pdfEngine';
import { SAMPLE_PRESETS } from '../fixtures/samplePdfs';
import { generateId } from '../utils/crypto';
import { extractPageText, clearPdfJsCache } from '../engine/pdfRenderer';
import { calculateRotatedDimensions, displayRotation, rotateOverlay } from '../utils/coordinates';

interface EditorContextType {
  state: ProjectState;
  inspections: Map<string, DocumentInspection>;
  savedSignatures: SavedSignature[];
  searchQuery: string;
  searchResults: SearchMatch[];
  activeSearchIndex: number;
  
  // Navigation & Tool Selection
  setMode: (mode: WorkbenchMode) => void;
  setTool: (tool: MarkupTool | FormTool) => void;
  setSelectedPage: (pageId: string | null) => void;
  setSelectedObjects: (objectIds: string[]) => void;
  setZoom: (zoom: number | ((prev: number) => number)) => void;
  
  // Document Lifecycle
  openDocumentFromFile: (file: File) => Promise<void>;
  openDocumentFromBytes: (fileName: string, bytes: Uint8Array) => Promise<void>;
  loadSample: (sampleId: string) => Promise<void>;
  insertExternalPdf: (file: File) => Promise<void>;
  closeDocument: () => void;
  
  // Page Operations
  reorderPage: (fromIndex: number, toIndex: number) => void;
  rotatePage: (pageId: string, angleDelta?: 90 | 180 | 270) => void;
  rotateAllPages: (angleDelta: 90 | 180 | 270) => void;
  deletePage: (pageId: string) => void;
  duplicatePage: (pageId: string) => void;
  insertBlankPage: (afterIndex: number) => void;
  
  // Object / Markup Operations
  addObject: (obj: Omit<OverlayObject, 'id' | 'zIndex'> & { id?: string; zIndex?: number }) => string;
  updateObject: (id: string, patch: Partial<OverlayObject>) => void;
  deleteSelectedObjects: () => void;
  duplicateSelectedObjects: () => void;
  bringToFront: (id: string) => void;
  sendToBack: (id: string) => void;
  
  // Form Field Operations
  setFormFieldValue: (name: string, value: string | boolean) => void;
  /** Sets many fields as one undoable step (auto-fill, "fill blanks with N/A"). */
  setFormValues: (values: Record<string, string | boolean>, description: string) => void;
  /** Why a field has its value (auto-filled, N/A filler...). Cleared when the user edits the field. */
  fieldMarks: Record<string, FieldMark>;
  setFieldMarks: (next: Record<string, FieldMark> | ((prev: Record<string, FieldMark>) => Record<string, FieldMark>)) => void;
  /** The field the user is working on, shared by the form panel and the page. */
  focusedField: string | null;
  setFocusedField: (name: string | null) => void;
  /**
   * Swaps a source's bytes for a structurally edited copy (for example after
   * unlinking a shared field), keeping pages, overlays and typed values.
   * `renamed` maps an old field name to the names that replaced it: text and
   * choice boxes inherit the old value; checkboxes keep the state each box
   * has in the new copy unless the user changed the old value. `fixes` counts
   * the box fixes (default: the number of new names). The page count must not
   * change. One undo step, which also brings the old bytes back.
   */
  replaceSourceBytes: (
    sourceId: string,
    bytes: Uint8Array,
    options: { description: string; renamed?: Record<string, string[]>; fixes?: number },
  ) => Promise<void>;
  
  /** Removes one overlay as an undoable step (e.g. an empty text box left behind). */
  deleteObject: (id: string) => void;
  /**
   * The signature or initials chosen in the signature dialog. In Sign mode each
   * click on the page places it, until Esc or another tool clears it.
   */
  armedStamp: ArmedStamp | null;
  setArmedStamp: (stamp: ArmedStamp | null) => void;

  // History
  undo: () => void;
  redo: () => void;
  canUndo: boolean;
  canRedo: boolean;
  
  // Signatures Vault
  saveSignatureToVault: (sig: Omit<SavedSignature, 'id' | 'createdAt'>) => void;
  deleteSavedSignature: (id: string) => void;
  /** Re-reads saved signatures from this device, e.g. after a backup import. */
  reloadSavedSignatures: () => void;
  
  // Search
  setSearchQuery: (query: string) => void;
  goToNextMatch: () => void;
  goToPrevMatch: () => void;
  
}

const STORAGE_KEY_SIGNATURES = 'pdfmanager_blackline_signatures_v1';
const MAX_HISTORY = 35;
const MAX_FILE_BYTES = 100 * 1024 * 1024;

const initialProjectState: ProjectState = {
  version: 1,
  projectName: '',
  sources: [],
  pages: [],
  objects: [],
  formValues: {},
  selectedPageId: null,
  selectedObjectIds: [],
  activeTool: 'select',
  activeMode: 'select',
  zoom: 1.0,
  fitMode: 'fit-width',
  isDirty: false,
  lastSavedAt: null,
  editCount: 0,
};

const EditorContext = createContext<EditorContextType | null>(null);

const clone = <T,>(value: T): T => JSON.parse(JSON.stringify(value));

export const EditorProvider: React.FC<{ children: React.ReactNode }> = ({ children }) => {
  // The project state lives in a ref, the single source of truth: callers that
  // resume after an await (unlinking, inserting a PDF) always build on the
  // latest state, and no history step is recorded inside a React updater
  // (StrictMode runs those twice). React state mirrors it for rendering.
  const [state, setStateMirror] = useState<ProjectState>(initialProjectState);
  const stateRef = useRef<ProjectState>(initialProjectState);
  const [inspections, setInspectionsMirror] = useState<Map<string, DocumentInspection>>(new Map());
  const inspectionsRef = useRef<Map<string, DocumentInspection>>(new Map());
  const historyRef = useRef<{ entries: HistoryEntry[]; index: number }>({ entries: [], index: -1 });
  const [historyView, setHistoryView] = useState({ canUndo: false, canRedo: false });
  const [savedSignatures, setSavedSignatures] = useState<SavedSignature[]>([]);
  const [searchQuery, setSearchQuery] = useState('');
  const [searchResults, setSearchResults] = useState<SearchMatch[]>([]);
  const [activeSearchIndex, setActiveSearchIndex] = useState(0);
  const [fieldMarks, setFieldMarks] = useState<Record<string, FieldMark>>({});
  const [focusedField, setFocusedField] = useState<string | null>(null);
  const [armedStamp, setArmedStamp] = useState<ArmedStamp | null>(null);

  const commit = useCallback((next: ProjectState) => {
    stateRef.current = next;
    setStateMirror(next);
  }, []);

  /** A change that isn't an undo step (selection, zoom, dragging). */
  const update = useCallback((recipe: (prev: ProjectState) => ProjectState) => {
    const prev = stateRef.current;
    const next = recipe(prev);
    if (next !== prev) commit(next);
  }, [commit]);

  const commitInspections = useCallback((next: Map<string, DocumentInspection>) => {
    inspectionsRef.current = next;
    setInspectionsMirror(next);
  }, []);

  const syncHistoryView = useCallback(() => {
    const { entries, index } = historyRef.current;
    const canUndo = index > 0;
    const canRedo = index < entries.length - 1;
    setHistoryView(prev => (prev.canUndo === canUndo && prev.canRedo === canRedo ? prev : { canUndo, canRedo }));
  }, []);

  /** A history entry for the project as it is now (sources and inspections are shared, never mutated). */
  const snapshot = useCallback((project: ProjectState, description: string): HistoryEntry => ({
    pages: clone(project.pages),
    objects: clone(project.objects),
    formValues: { ...project.formValues },
    sources: project.sources,
    inspections: new Map(inspectionsRef.current),
    description,
    timestamp: Date.now(),
  }), []);

  const pushHistory = useCallback((project: ProjectState, description: string) => {
    const { entries, index } = historyRef.current;
    const updated = [...entries.slice(0, index + 1), snapshot(project, description)];
    const kept = updated.length > MAX_HISTORY ? updated.slice(updated.length - MAX_HISTORY) : updated;
    historyRef.current = { entries: kept, index: kept.length - 1 };
    syncHistoryView();
  }, [snapshot, syncHistoryView]);

  const resetHistory = useCallback((project: ProjectState | null, description = 'Document Opened') => {
    historyRef.current = project ? { entries: [snapshot(project, description)], index: 0 } : { entries: [], index: -1 };
    syncHistoryView();
  }, [snapshot, syncHistoryView]);

  /**
   * An undoable edit: builds the next state from the latest one and records
   * it as one history step. Returning null (or the same state) changes nothing.
   */
  const edit = useCallback((recipe: (prev: ProjectState) => ProjectState | null, description: string) => {
    const prev = stateRef.current;
    const next = recipe(prev);
    if (!next || next === prev) return;
    commit(next);
    pushHistory(next, description);
  }, [commit, pushHistory]);

  // Open Document from raw bytes
  const openDocumentFromBytes = useCallback(async (fileName: string, bytes: Uint8Array) => {
    try {
      clearPdfJsCache();
      const { sourceDoc, inspection } = await inspectPdfDocument(fileName, bytes);

      const initialPages: PageNode[] = inspection.pages.map((p, idx) => ({
        pageId: generateId('pg'),
        sourceId: sourceDoc.sourceId,
        sourcePageIndex: idx,
        rotationDelta: 0,
        width: p.width,
        height: p.height,
      }));

      // Initialize form values from inspection
      const initialFormValues: Record<string, string | boolean> = {};
      inspection.formFields.forEach(f => {
        initialFormValues[f.name] = f.value;
      });

      commitInspections(new Map([[sourceDoc.sourceId, inspection]]));

      const newState: ProjectState = {
        version: 1,
        projectName: fileName.replace(/\.[^/.]+$/, ''),
        sources: [sourceDoc],
        pages: initialPages,
        objects: [],
        formValues: initialFormValues,
        selectedPageId: initialPages[0]?.pageId || null,
        selectedObjectIds: [],
        activeTool: 'select',
        activeMode: inspection.formFields.length > 0 ? 'form' : 'select',
        zoom: 1.0,
        fitMode: 'fit-width',
        isDirty: false,
        lastSavedAt: null,
        editCount: 0,
      };

      commit(newState);
      resetHistory(newState);
      setSearchQuery('');
      setSearchResults([]);
      setFieldMarks({});
      setFocusedField(null);
    } catch (err) {
      console.error('Failed to open PDF:', err);
      throw err instanceof Error
        ? err
        : new Error('The PDF could not be opened because it is damaged or unsupported.');
    }
  }, [commit, commitInspections, resetHistory]);

  const openDocumentFromFile = useCallback(async (file: File) => {
    if (file.size === 0) {
      throw new Error('The selected PDF is empty.');
    }
    if (file.size > MAX_FILE_BYTES) {
      throw new Error('This MVP supports PDFs up to 100 MB.');
    }
    const arrayBuffer = await file.arrayBuffer();
    await openDocumentFromBytes(file.name, new Uint8Array(arrayBuffer));
  }, [openDocumentFromBytes]);

  const loadSample = useCallback(async (sampleId: string) => {
    const preset = SAMPLE_PRESETS.find(p => p.id === sampleId);
    if (!preset) return;
    const bytes = await preset.generator();
    await openDocumentFromBytes(`${preset.title}.pdf`, bytes);
  }, [openDocumentFromBytes]);

  // Load device-local preferences. Documents only open after an explicit user action.
  useEffect(() => {
    try {
      const sigsJson = localStorage.getItem(STORAGE_KEY_SIGNATURES);
      if (sigsJson) {
        setSavedSignatures(JSON.parse(sigsJson));
      }
    } catch (e) {
      console.warn('Storage init note:', e);
    }

  }, []);

  const insertExternalPdf = useCallback(async (file: File) => {
    try {
      const arrayBuffer = await file.arrayBuffer();
      const bytes = new Uint8Array(arrayBuffer);
      const { sourceDoc, inspection } = await inspectPdfDocument(file.name, bytes);
      // Nothing to insert into if the document was closed meanwhile.
      if (!stateRef.current.sources.length) return;

      commitInspections(new Map(inspectionsRef.current).set(sourceDoc.sourceId, inspection));

      const newPages: PageNode[] = inspection.pages.map((p, idx) => ({
        pageId: generateId('pg'),
        sourceId: sourceDoc.sourceId,
        sourcePageIndex: idx,
        rotationDelta: 0,
        width: p.width,
        height: p.height,
        customTitle: `${file.name} (P${idx + 1})`,
      }));

      edit(prev => ({
        ...prev,
        sources: [...prev.sources, sourceDoc],
        pages: [...prev.pages, ...newPages],
        isDirty: true,
        editCount: prev.editCount + 1,
      }), `Inserted ${file.name}`);
    } catch (err) {
      console.error('Failed to insert external PDF:', err);
      alert('Could not insert the selected PDF.');
    }
  }, [commitInspections, edit]);

  const closeDocument = useCallback(() => {
    clearPdfJsCache();
    commit(initialProjectState);
    resetHistory(null);
    commitInspections(new Map());
    setSearchQuery('');
    setSearchResults([]);
    setFieldMarks({});
    setFocusedField(null);
  }, [commit, commitInspections, resetHistory]);

  /** The page's size as displayed (after its own /Rotate and any added rotation). */
  const displayedSize = useCallback((page: PageNode) => {
    const own = page.isBlank ? 0 : inspectionsRef.current.get(page.sourceId)?.pages[page.sourcePageIndex]?.rotation;
    return calculateRotatedDimensions(page.width, page.height, displayRotation(own, page.rotationDelta));
  }, []);

  /** Turns the given pages, keeping each overlay on the same spot of the content. */
  const turnPages = useCallback((prev: ProjectState, pageIds: Set<string>, angleDelta: 90 | 180 | 270) => {
    const before = new Map(prev.pages.filter(page => pageIds.has(page.pageId)).map(page => [page.pageId, displayedSize(page)]));
    if (!before.size) return null;
    const pages = prev.pages.map(page => (pageIds.has(page.pageId)
      ? { ...page, rotationDelta: ((page.rotationDelta + angleDelta) % 360) as 0 | 90 | 180 | 270 }
      : page));
    const objects = prev.objects.map(obj => {
      const size = before.get(obj.pageId);
      return size ? rotateOverlay(obj, angleDelta, size) : obj;
    });
    return { ...prev, pages, objects, isDirty: true, editCount: prev.editCount + 1 };
  }, [displayedSize]);

  // Page Operations
  const reorderPage = useCallback((fromIndex: number, toIndex: number) => {
    if (fromIndex === toIndex) return;
    edit(prev => {
      const nextPages = [...prev.pages];
      const [moved] = nextPages.splice(fromIndex, 1);
      if (!moved) return null;
      nextPages.splice(toIndex, 0, moved);
      return {
        ...prev,
        pages: nextPages,
        isDirty: true,
        editCount: prev.editCount + 1,
      };
    }, 'Reordered Pages');
  }, [edit]);

  const rotatePage = useCallback((pageId: string, angleDelta: 90 | 180 | 270 = 90) => {
    edit(prev => turnPages(prev, new Set([pageId]), angleDelta), 'Rotated Page');
  }, [edit, turnPages]);

  const rotateAllPages = useCallback((angleDelta: 90 | 180 | 270) => {
    edit(prev => turnPages(prev, new Set(prev.pages.map(page => page.pageId)), angleDelta), 'Rotated All Pages');
  }, [edit, turnPages]);

  const deletePage = useCallback((pageId: string) => {
    if (stateRef.current.pages.length <= 1) {
      alert('Cannot delete the last remaining page.');
      return;
    }
    edit(prev => {
      const nextPages = prev.pages.filter(p => p.pageId !== pageId);
      if (nextPages.length === prev.pages.length || !nextPages.length) return null;
      const nextObjects = prev.objects.filter(o => o.pageId !== pageId);
      const nextSelected = prev.selectedPageId === pageId ? (nextPages[0]?.pageId || null) : prev.selectedPageId;
      return {
        ...prev,
        pages: nextPages,
        objects: nextObjects,
        selectedPageId: nextSelected,
        isDirty: true,
        editCount: prev.editCount + 1,
      };
    }, 'Deleted Page');
  }, [edit]);

  const duplicatePage = useCallback((pageId: string) => {
    edit(prev => {
      const idx = prev.pages.findIndex(p => p.pageId === pageId);
      if (idx === -1) return null;
      const target = prev.pages[idx];
      const newPage: PageNode = {
        ...target,
        pageId: generateId('pg'),
        customTitle: `${target.customTitle || 'Page'} (Copy)`,
      };
      const nextPages = [...prev.pages];
      nextPages.splice(idx + 1, 0, newPage);
      return {
        ...prev,
        pages: nextPages,
        isDirty: true,
        editCount: prev.editCount + 1,
      };
    }, 'Duplicated Page');
  }, [edit]);

  const insertBlankPage = useCallback((afterIndex: number) => {
    edit(prev => {
      const refPage = prev.pages[afterIndex] || prev.pages[0];
      const newPage: PageNode = {
        pageId: generateId('pg'),
        sourceId: 'blank',
        sourcePageIndex: 0,
        rotationDelta: 0,
        width: refPage ? refPage.width : 612,
        height: refPage ? refPage.height : 792,
        isBlank: true,
        customTitle: 'Blank Page',
      };
      const nextPages = [...prev.pages];
      nextPages.splice(afterIndex + 1, 0, newPage);
      return {
        ...prev,
        pages: nextPages,
        selectedPageId: newPage.pageId,
        isDirty: true,
        editCount: prev.editCount + 1,
      };
    }, 'Inserted Blank Page');
  }, [edit]);

  // Object Operations
  const addObject = useCallback((obj: Omit<OverlayObject, 'id' | 'zIndex'> & { id?: string; zIndex?: number }) => {
    const id = obj.id || generateId('obj');
    edit(prev => {
      const pageObjs = prev.objects.filter(o => o.pageId === obj.pageId);
      const maxZ = pageObjs.length > 0 ? Math.max(...pageObjs.map(o => o.zIndex)) : 0;
      const newObj: OverlayObject = {
        ...obj,
        id,
        zIndex: obj.zIndex ?? (maxZ + 1),
      };
      return {
        ...prev,
        objects: [...prev.objects, newObj],
        selectedObjectIds: [id],
        isDirty: true,
        editCount: prev.editCount + 1,
      };
    }, `Added ${obj.type}`);
    return id;
  }, [edit]);

  const updateObject = useCallback((id: string, patch: Partial<OverlayObject>) => {
    update(prev => ({
      ...prev,
      objects: prev.objects.map(o => (o.id === id ? { ...o, ...patch } : o)),
      isDirty: true,
      editCount: prev.editCount + 1,
    }));
  }, [update]);

  const deleteObject = useCallback((id: string) => {
    edit(prev => {
      if (!prev.objects.some(o => o.id === id)) return null;
      return {
        ...prev,
        objects: prev.objects.filter(o => o.id !== id),
        selectedObjectIds: prev.selectedObjectIds.filter(selected => selected !== id),
        isDirty: true,
        editCount: prev.editCount + 1,
      };
    }, 'Deleted Object');
  }, [edit]);

  const deleteSelectedObjects = useCallback(() => {
    edit(prev => {
      if (prev.selectedObjectIds.length === 0) return null;
      return {
        ...prev,
        objects: prev.objects.filter(o => !prev.selectedObjectIds.includes(o.id)),
        selectedObjectIds: [],
        isDirty: true,
        editCount: prev.editCount + 1,
      };
    }, 'Deleted Objects');
  }, [edit]);

  const duplicateSelectedObjects = useCallback(() => {
    edit(prev => {
      if (prev.selectedObjectIds.length === 0) return null;
      const selected = prev.objects.filter(o => prev.selectedObjectIds.includes(o.id));
      const duplicates: OverlayObject[] = selected.map(o => ({
        ...o,
        id: generateId('obj'),
        x: o.x + 15,
        y: o.y + 15,
        zIndex: o.zIndex + 1,
      }));
      return {
        ...prev,
        objects: [...prev.objects, ...duplicates],
        selectedObjectIds: duplicates.map(d => d.id),
        isDirty: true,
        editCount: prev.editCount + 1,
      };
    }, 'Duplicated Objects');
  }, [edit]);

  const bringToFront = useCallback((id: string) => {
    update(prev => {
      const target = prev.objects.find(o => o.id === id);
      if (!target) return prev;
      const pageObjs = prev.objects.filter(o => o.pageId === target.pageId);
      const maxZ = Math.max(...pageObjs.map(o => o.zIndex), 0);
      const nextObjs = prev.objects.map(o => (o.id === id ? { ...o, zIndex: maxZ + 1 } : o));
      return { ...prev, objects: nextObjs, isDirty: true };
    });
  }, [update]);

  const sendToBack = useCallback((id: string) => {
    update(prev => {
      const target = prev.objects.find(o => o.id === id);
      if (!target) return prev;
      const pageObjs = prev.objects.filter(o => o.pageId === target.pageId);
      const minZ = Math.min(...pageObjs.map(o => o.zIndex), 0);
      const nextObjs = prev.objects.map(o => (o.id === id ? { ...o, zIndex: Math.max(0, minZ - 1) } : o));
      return { ...prev, objects: nextObjs, isDirty: true };
    });
  }, [update]);

  // Form Fields
  const setFormFieldValue = useCallback((name: string, value: string | boolean) => {
    setFieldMarks(prev => {
      if (!(name in prev)) return prev;
      const next = { ...prev };
      delete next[name];
      return next;
    });
    edit(prev => ({
      ...prev,
      formValues: { ...prev.formValues, [name]: value },
      isDirty: true,
      editCount: prev.editCount + 1,
    }), `Updated ${name}`);
  }, [edit]);

  const setFormValues = useCallback((values: Record<string, string | boolean>, description: string) => {
    if (Object.keys(values).length === 0) return;
    edit(prev => ({
      ...prev,
      formValues: { ...prev.formValues, ...values },
      isDirty: true,
      editCount: prev.editCount + 1,
    }), description);
  }, [edit]);

  const replaceSourceBytes = useCallback(async (
    sourceId: string,
    bytes: Uint8Array,
    options: { description: string; renamed?: Record<string, string[]>; fixes?: number },
  ) => {
    const current = stateRef.current.sources.find(source => source.sourceId === sourceId);
    if (!current) throw new Error('That document is no longer open.');
    const before = inspectionsRef.current.get(sourceId);
    const { sourceDoc, inspection } = await inspectPdfDocument(current.fileName, bytes);
    if (inspection.pageCount !== current.pageCount) {
      throw new Error('The edited copy has a different number of pages, so it was not swapped in.');
    }
    // The document was closed (or another opened) while the copy was read: leave it alone.
    const latest = stateRef.current.sources.find(source => source.sourceId === sourceId);
    if (!latest) return;
    if (latest !== current) throw new Error('The document changed while it was being updated, so nothing was swapped in.');

    const renamed = options.renamed ?? {};
    const fixes = options.fixes ?? Object.values(renamed).reduce((total, names) => total + names.length, 0);
    const replacement: SourceDocument = {
      ...sourceDoc,
      sourceId,
      uploadedAt: current.uploadedAt,
      originalSha256: current.originalSha256 ?? current.sha256,
      boxFixes: (current.boxFixes ?? 0) + fixes,
    };
    clearPdfJsCache(sourceId);
    commitInspections(new Map(inspectionsRef.current).set(sourceId, inspection));
    edit(prev => {
      // Values typed into every open document stay; new boxes start with what the file holds.
      const nextFormValues: Record<string, string | boolean> = { ...prev.formValues };
      const fieldsByName = new Map(inspection.formFields.map(field => [field.name, field]));
      for (const field of inspection.formFields) {
        if (!(field.name in nextFormValues)) nextFormValues[field.name] = field.value;
      }
      for (const [oldName, newNames] of Object.entries(renamed)) {
        if (!(oldName in prev.formValues)) continue;
        const typed = prev.formValues[oldName];
        const fromFile = before?.formFields.find(field => field.name === oldName)?.value;
        const userChanged = fromFile === undefined || typed !== fromFile;
        for (const name of [oldName, ...newNames]) {
          const field = fieldsByName.get(name);
          if (!field) continue;
          if (field.type === 'checkbox') {
            // Each box now holds its own state, read back from the file; a box
            // pair that worked like a radio button keeps the one that was
            // ticked. Only a value the user set applies to every box.
            nextFormValues[name] = userChanged ? typed : field.value;
          } else if (name !== oldName) {
            nextFormValues[name] = typed;
          }
        }
      }
      return {
        ...prev,
        sources: prev.sources.map(source => (source.sourceId === sourceId ? replacement : source)),
        formValues: nextFormValues,
        isDirty: true,
        editCount: prev.editCount + 1,
      };
    }, options.description);
    setFieldMarks(prev => {
      const next = { ...prev };
      for (const oldName of Object.keys(renamed)) delete next[oldName];
      return next;
    });
  }, [commitInspections, edit]);

  // Undo / Redo: restore pages, overlays, answers and the working copies with their inspections.
  const restore = useCallback((target: HistoryEntry) => {
    const prev = stateRef.current;
    for (const source of target.sources) {
      const shown = prev.sources.find(item => item.sourceId === source.sourceId);
      if (shown && shown !== source) clearPdfJsCache(source.sourceId);
    }
    commitInspections(new Map(target.inspections));
    commit({
      ...prev,
      pages: clone(target.pages),
      objects: clone(target.objects),
      formValues: { ...target.formValues },
      sources: target.sources,
      isDirty: true,
    });
  }, [commit, commitInspections]);

  const undo = useCallback(() => {
    const { entries, index } = historyRef.current;
    if (index <= 0) return;
    restore(entries[index - 1]);
    historyRef.current = { entries, index: index - 1 };
    syncHistoryView();
  }, [restore, syncHistoryView]);

  const redo = useCallback(() => {
    const { entries, index } = historyRef.current;
    if (index >= entries.length - 1) return;
    restore(entries[index + 1]);
    historyRef.current = { entries, index: index + 1 };
    syncHistoryView();
  }, [restore, syncHistoryView]);

  // Signatures Vault
  const saveSignatureToVault = useCallback((sig: Omit<SavedSignature, 'id' | 'createdAt'>) => {
    const newSig: SavedSignature = {
      ...sig,
      id: generateId('sig'),
      createdAt: Date.now(),
    };
    setSavedSignatures(prev => {
      const next = [newSig, ...prev];
      localStorage.setItem(STORAGE_KEY_SIGNATURES, JSON.stringify(next));
      return next;
    });
  }, []);

  const reloadSavedSignatures = useCallback(() => {
    try {
      const json = localStorage.getItem(STORAGE_KEY_SIGNATURES);
      setSavedSignatures(json ? JSON.parse(json) : []);
    } catch (e) {
      console.warn('Signature reload note:', e);
    }
  }, []);

  const deleteSavedSignature = useCallback((id: string) => {
    setSavedSignatures(prev => {
      const next = prev.filter(s => s.id !== id);
      localStorage.setItem(STORAGE_KEY_SIGNATURES, JSON.stringify(next));
      return next;
    });
  }, []);

  // Text Search
  useEffect(() => {
    if (!searchQuery.trim() || state.sources.length === 0) {
      setSearchResults([]);
      return;
    }

    let isMounted = true;
    const q = searchQuery.toLowerCase();

    async function runSearch() {
      const matches: SearchMatch[] = [];
      for (let pIdx = 0; pIdx < state.pages.length; pIdx++) {
        const page = state.pages[pIdx];
        const src = state.sources.find(s => s.sourceId === page.sourceId);
        if (src) {
          const text = await extractPageText(src.sourceId, src.bytes, page.sourcePageIndex);
          if (!isMounted) return;
          const lower = text.toLowerCase();
          let pos = 0;
          let matchIdx = 0;
          while ((pos = lower.indexOf(q, pos)) !== -1) {
            const snippet = text.substring(Math.max(0, pos - 20), Math.min(text.length, pos + q.length + 20));
            matches.push({
              pageIndex: pIdx,
              pageId: page.pageId,
              text: snippet,
              matchIndex: matchIdx++,
            });
            pos += q.length;
          }
        }
      }
      if (isMounted) {
        setSearchResults(matches);
        setActiveSearchIndex(0);
        if (matches.length > 0) {
          update(prev => ({ ...prev, selectedPageId: matches[0].pageId }));
        }
      }
    }

    runSearch();
    return () => { isMounted = false; };
  }, [searchQuery, state.pages, state.sources, update]);

  const goToNextMatch = useCallback(() => {
    if (searchResults.length === 0) return;
    const nextIdx = (activeSearchIndex + 1) % searchResults.length;
    setActiveSearchIndex(nextIdx);
    update(prev => ({ ...prev, selectedPageId: searchResults[nextIdx].pageId }));
  }, [activeSearchIndex, searchResults, update]);

  const goToPrevMatch = useCallback(() => {
    if (searchResults.length === 0) return;
    const prevIdx = (activeSearchIndex - 1 + searchResults.length) % searchResults.length;
    setActiveSearchIndex(prevIdx);
    update(prev => ({ ...prev, selectedPageId: searchResults[prevIdx].pageId }));
  }, [activeSearchIndex, searchResults, update]);

  return (
    <EditorContext.Provider
      value={{
        state,
        inspections,
        savedSignatures,
        searchQuery,
        searchResults,
        activeSearchIndex,
        setMode: mode => update(prev => ({ ...prev, activeMode: mode })),
        setTool: tool => update(prev => ({ ...prev, activeTool: tool })),
        setSelectedPage: id => update(prev => ({ ...prev, selectedPageId: id })),
        setSelectedObjects: ids => update(prev => ({ ...prev, selectedObjectIds: ids })),
        setZoom: z => update(prev => ({
          ...prev,
          zoom: typeof z === 'function' ? z(prev.zoom) : z,
        })),
        openDocumentFromFile,
        openDocumentFromBytes,
        loadSample,
        insertExternalPdf,
        closeDocument,
        reorderPage,
        rotatePage,
        rotateAllPages,
        deletePage,
        duplicatePage,
        insertBlankPage,
        addObject,
        updateObject,
        deleteSelectedObjects,
        duplicateSelectedObjects,
        bringToFront,
        sendToBack,
        setFormFieldValue,
        setFormValues,
        fieldMarks,
        setFieldMarks,
        focusedField,
        setFocusedField,
        replaceSourceBytes,
        deleteObject,
        armedStamp,
        setArmedStamp,
        undo,
        redo,
        canUndo: historyView.canUndo,
        canRedo: historyView.canRedo,
        saveSignatureToVault,
        deleteSavedSignature,
        reloadSavedSignatures,
        setSearchQuery,
        goToNextMatch,
        goToPrevMatch,
      }}
    >
      {children}
    </EditorContext.Provider>
  );
};

export const useEditor = () => {
  const ctx = useContext(EditorContext);
  if (!ctx) throw new Error('useEditor must be used within EditorProvider');
  return ctx;
};
