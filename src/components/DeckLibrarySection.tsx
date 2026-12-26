import React, { useState, useEffect, useRef, useCallback, useMemo } from 'react';
import { createPortal } from 'react-dom';
import { motion, AnimatePresence } from 'framer-motion';
import {
  Folder,
  FolderPlus,
  ArrowUpDown,
  Pencil,
  GripVertical,
  Check,
  X,
  Play,
  Download,
  Trash2,
  ChevronRight
} from 'lucide-react';

// --- Shared Types ---
export interface LibraryDeck {
  id?: string;
  title: string;
  cards: { front: string; back: string; note?: string; tag?: { color?: string; name?: string }[] }[];
  rootTitle?: string;
  rootCards?: { front: string; back: string; note?: string; tag?: { color?: string; name?: string }[] }[];
  importedAt?: string;
  folderId?: string | null;
  order?: number;
}

export interface DeckFolder {
  id: string;
  name: string;
  createdAt: string;
  order?: number;
}

export type LibrarySortOption = 'time_asc' | 'time_desc' | 'name_asc' | 'cards_desc' | 'custom';

export interface LibraryPrefs {
  sortBy: LibrarySortOption;
  mixedRootOrder: string[];
}

export type RootLibraryItem =
  | { type: 'folder'; key: string; folder: DeckFolder; decks: LibraryDeck[]; totalCards: number }
  | { type: 'deck'; key: string; deck: LibraryDeck };

// --- Storage Keys & Helpers ---
export const DB_KEY_FOLDERS = 'flashcards_folders';
export const DB_KEY_LIBRARY_PREFS = 'flashcards_library_prefs';

export const DEFAULT_LIBRARY_PREFS: LibraryPrefs = {
  sortBy: 'time_asc',
  mixedRootOrder: []
};

const SORT_OPTIONS: { value: LibrarySortOption; label: string }[] = [
  { value: 'time_asc', label: '加入時間（舊 → 新）' },
  { value: 'time_desc', label: '加入時間（新 → 舊）' },
  { value: 'name_asc', label: '名稱（A → Z）' },
  { value: 'cards_desc', label: '題數（多 → 少）' },
  { value: 'custom', label: '自訂順序' }
];

const VIEW_EASE = [0.32, 0.72, 0, 1] as const;
const LONG_PRESS_MS = 280;
const CANCEL_MOVE_PX = 10;
const AUTO_SCROLL_EDGE_PX = 64;
const AUTO_SCROLL_STEP_PX = 9;
const FOLDER_EXIT_BUFFER_PX = 16;

const generateId = () => Math.random().toString(36).substring(2, 9);

const getTimestamp = () => {
  const d = new Date();
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')} ${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}:${String(d.getSeconds()).padStart(2, '0')}`;
};

const parseTimestamp = (ts?: string): number => {
  if (!ts) return 0;
  const parsed = Date.parse(ts.replace(' ', 'T'));
  return Number.isNaN(parsed) ? 0 : parsed;
};

export const folderKey = (id: string) => `folder:${id}`;
export const deckKey = (id: string) => `deck:${id}`;

export const sanitizeFolders = (raw: unknown): DeckFolder[] => {
  if (!Array.isArray(raw)) return [];
  const result: DeckFolder[] = [];
  const seen = new Set<string>();
  for (const item of raw) {
    if (!item || typeof item !== 'object' || Array.isArray(item)) continue;
    const candidate = item as Record<string, unknown>;
    const id = typeof candidate.id === 'string' && candidate.id.trim() ? candidate.id.trim() : '';
    const name = typeof candidate.name === 'string' && candidate.name.trim() ? candidate.name.trim() : '';
    if (!id || !name || seen.has(id)) continue;
    seen.add(id);
    result.push({
      id,
      name,
      createdAt: typeof candidate.createdAt === 'string' ? candidate.createdAt : getTimestamp(),
      order: typeof candidate.order === 'number' ? candidate.order : undefined
    });
  }
  return result;
};

export const sanitizeLibraryPrefs = (raw: unknown): LibraryPrefs => {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    return { ...DEFAULT_LIBRARY_PREFS };
  }
  const candidate = raw as Record<string, unknown>;
  const validSorts: LibrarySortOption[] = ['time_asc', 'time_desc', 'name_asc', 'cards_desc', 'custom'];
  const sortBy = validSorts.includes(candidate.sortBy as LibrarySortOption)
    ? (candidate.sortBy as LibrarySortOption)
    : 'time_asc';
  const mixedRootOrder = Array.isArray(candidate.mixedRootOrder)
    ? candidate.mixedRootOrder.filter((k): k is string => typeof k === 'string')
    : [];
  return { sortBy, mixedRootOrder };
};

export const getFolders = (): DeckFolder[] => {
  try {
    return sanitizeFolders(JSON.parse(localStorage.getItem(DB_KEY_FOLDERS) || '[]'));
  } catch {
    return [];
  }
};

export const saveFolders = (folders: DeckFolder[]) => {
  localStorage.setItem(DB_KEY_FOLDERS, JSON.stringify(folders));
};

export const getLibraryPrefs = (): LibraryPrefs => {
  try {
    return sanitizeLibraryPrefs(JSON.parse(localStorage.getItem(DB_KEY_LIBRARY_PREFS) || '{}'));
  } catch {
    return { ...DEFAULT_LIBRARY_PREFS };
  }
};

export const saveLibraryPrefs = (prefs: LibraryPrefs) => {
  localStorage.setItem(DB_KEY_LIBRARY_PREFS, JSON.stringify(prefs));
};

export const ensureDeckIds = (decks: LibraryDeck[]): { decks: LibraryDeck[]; changed: boolean } => {
  let changed = false;
  const seen = new Set<string>();
  const next = decks.map((dk) => {
    if (dk.id && !seen.has(dk.id)) {
      seen.add(dk.id);
      return dk;
    }
    changed = true;
    let id = generateId();
    while (seen.has(id)) {
      id = generateId();
    }
    seen.add(id);
    return { ...dk, id };
  });
  return { decks: next, changed };
};

const reconcileRootOrder = (
  currentOrder: string[],
  folders: DeckFolder[],
  rootDecks: LibraryDeck[]
): string[] => {
  const validFolderKeys = folders.map((f) => folderKey(f.id));
  const validDeckKeys = rootDecks.map((d) => deckKey(d.id!));
  const validSet = new Set([...validFolderKeys, ...validDeckKeys]);

  const seen = new Set<string>();
  const ordered: string[] = [];
  for (const key of currentOrder) {
    if (validSet.has(key) && !seen.has(key)) {
      seen.add(key);
      ordered.push(key);
    }
  }
  for (const fk of validFolderKeys) {
    if (!seen.has(fk)) {
      seen.add(fk);
      ordered.push(fk);
    }
  }
  for (const dk of validDeckKeys) {
    if (!seen.has(dk)) {
      seen.add(dk);
      ordered.push(dk);
    }
  }
  return ordered;
};

const sortDecksByOption = (decks: LibraryDeck[], sortBy: LibrarySortOption): LibraryDeck[] => {
  const copy = [...decks];
  if (sortBy === 'custom') {
    return copy.sort((a, b) => {
      const ao = typeof a.order === 'number' ? a.order : Number.MAX_SAFE_INTEGER;
      const bo = typeof b.order === 'number' ? b.order : Number.MAX_SAFE_INTEGER;
      if (ao !== bo) return ao - bo;
      return parseTimestamp(a.importedAt) - parseTimestamp(b.importedAt);
    });
  }
  if (sortBy === 'time_desc') {
    return copy.sort((a, b) => parseTimestamp(b.importedAt) - parseTimestamp(a.importedAt));
  }
  if (sortBy === 'name_asc') {
    return copy.sort((a, b) => a.title.localeCompare(b.title, 'zh-Hant'));
  }
  if (sortBy === 'cards_desc') {
    return copy.sort((a, b) => {
      if (b.cards.length !== a.cards.length) return b.cards.length - a.cards.length;
      return parseTimestamp(a.importedAt) - parseTimestamp(b.importedAt);
    });
  }
  // time_asc (default)
  return copy.sort((a, b) => parseTimestamp(a.importedAt) - parseTimestamp(b.importedAt));
};

const sortFoldersByOption = <T extends { folder: DeckFolder; decks: LibraryDeck[]; totalCards: number }>(
  items: T[],
  sortBy: LibrarySortOption
): T[] => {
  const copy = [...items];
  if (sortBy === 'time_desc') {
    return copy.sort((a, b) => parseTimestamp(b.folder.createdAt) - parseTimestamp(a.folder.createdAt));
  }
  if (sortBy === 'name_asc') {
    return copy.sort((a, b) => a.folder.name.localeCompare(b.folder.name, 'zh-Hant'));
  }
  if (sortBy === 'cards_desc') {
    return copy.sort((a, b) => {
      if (b.totalCards !== a.totalCards) return b.totalCards - a.totalCards;
      if (b.decks.length !== a.decks.length) return b.decks.length - a.decks.length;
      return parseTimestamp(a.folder.createdAt) - parseTimestamp(b.folder.createdAt);
    });
  }
  // time_asc (default)
  return copy.sort((a, b) => parseTimestamp(a.folder.createdAt) - parseTimestamp(b.folder.createdAt));
};

type DropTarget =
  | { type: 'into-folder'; folderId: string }
  | { type: 'reorder'; targetKey: string; position: 'before' | 'after' };

interface DragSession {
  mode: 'touch' | 'mouse';
  primaryId: number;
  itemType: 'deck' | 'folder';
  primaryKey: string;
  primaryItemId: string;
  selectedDeckIds: string[];
  originFolderId: string | null;
  activeScope: 'root' | 'folder';
  pointerX: number;
  pointerY: number;
  offsetX: number;
  offsetY: number;
  cardWidth: number;
}

interface PendingPress {
  mode: 'touch' | 'mouse';
  primaryId: number;
  startX: number;
  startY: number;
  key: string;
  itemType: 'deck' | 'folder';
  itemId: string;
  originFolderId: string | null;
  rect: DOMRect;
}

interface PromptOptions {
  submitText?: string;
  inputType?: 'text' | 'textarea';
  isDanger?: boolean;
  requireInput?: boolean;
  defaultValue?: string;
}

export function DeckLibrarySection({
  decks,
  setDecks,
  onStartQuiz,
  onExportDeck,
  onShowAlert,
  onShowPrompt,
  onEditModeChange,
  onOverlayOpenChange,
  isPreview = false
}: {
  decks: LibraryDeck[];
  setDecks: (next: LibraryDeck[]) => void;
  onStartQuiz: (deck: LibraryDeck) => void;
  onExportDeck: (deck: LibraryDeck) => void;
  onShowAlert: (msg: string) => void;
  onShowPrompt: (title: string, onSubmit: (val: string) => void, options?: PromptOptions) => void;
  onEditModeChange?: (isEditing: boolean) => void;
  onOverlayOpenChange?: (isOpen: boolean) => void;
  isPreview?: boolean;
}) {
  const [folders, setFolders] = useState<DeckFolder[]>(() => getFolders());
  const [prefs, setPrefs] = useState<LibraryPrefs>(() => getLibraryPrefs());
  const [isSortOpen, setIsSortOpen] = useState(false);
  const [isEditMode, setIsEditMode] = useState(false);
  const [openFolderId, setOpenFolderId] = useState<string | null>(null);
  const [deleteFolderTarget, setDeleteFolderTarget] = useState<DeckFolder | null>(null);
  const [isDeleteArmed, setIsDeleteArmed] = useState(false);

  const [dragSession, setDragSession] = useState<DragSession | null>(null);
  const [dropTarget, setDropTarget] = useState<DropTarget | null>(null);

  const sectionRef = useRef<HTMLDivElement | null>(null);
  const sortMenuRef = useRef<HTMLDivElement | null>(null);
  const folderModalRef = useRef<HTMLDivElement | null>(null);
  const folderModalBodyRef = useRef<HTMLDivElement | null>(null);
  const dragRef = useRef<DragSession | null>(null);
  const dropTargetRef = useRef<DropTarget | null>(null);
  const pendingRef = useRef<PendingPress | null>(null);
  const longPressTimerRef = useRef<number | null>(null);
  const lastTouchTimeRef = useRef(0);
  const lastDragEndTimeRef = useRef(0);
  const autoScrollRafRef = useRef<number | null>(null);
  const autoScrollDirRef = useRef(0);
  const secondaryTouchesRef = useRef<
    Map<
      number,
      {
        startX: number;
        startY: number;
        lastY: number;
        isScrolling: boolean;
        scrollParent: HTMLElement | null;
      }
    >
  >(new Map());
  const activeScrollTouchIdRef = useRef<number | null>(null);

  dragRef.current = dragSession;
  dropTargetRef.current = dropTarget;

  const foldersRef = useRef(folders);
  foldersRef.current = folders;
  const decksRef = useRef(decks);
  decksRef.current = decks;
  const prefsRef = useRef(prefs);
  prefsRef.current = prefs;
  const openFolderDecksRef = useRef<LibraryDeck[]>([]);

  // Notify parent when Edit Mode toggles so global swipe-back stays disabled during editing
  useEffect(() => {
    if (isPreview) return;
    onEditModeChange?.(isEditMode);
    return () => {
      onEditModeChange?.(false);
    };
  }, [isEditMode, onEditModeChange, isPreview]);

  // Notify parent when any library modal/dropdown is open so global swipe-back pauses
  const isAnyOverlayOpen = isSortOpen || Boolean(openFolderId) || Boolean(deleteFolderTarget);
  useEffect(() => {
    if (isPreview) return;
    onOverlayOpenChange?.(isAnyOverlayOpen);
    return () => {
      onOverlayOpenChange?.(false);
    };
  }, [isAnyOverlayOpen, onOverlayOpenChange, isPreview]);

  // Close sort dropdown on outside click
  useEffect(() => {
    if (!isSortOpen) return;
    const handleClick = (e: MouseEvent) => {
      if (sortMenuRef.current && !sortMenuRef.current.contains(e.target as Node)) {
        setIsSortOpen(false);
      }
    };
    document.addEventListener('mousedown', handleClick);
    return () => document.removeEventListener('mousedown', handleClick);
  }, [isSortOpen]);

  // Reset armed two-tap delete state whenever delete modal opens/changes/closes
  useEffect(() => {
    setIsDeleteArmed(false);
  }, [deleteFolderTarget]);

  const updateFolders = useCallback((next: DeckFolder[]) => {
    saveFolders(next);
    setFolders(next);
  }, []);

  const updatePrefs = useCallback((next: LibraryPrefs) => {
    saveLibraryPrefs(next);
    setPrefs(next);
  }, []);

  // Build folder-deck map & sorted items
  const validFolderIdSet = useMemo(() => new Set(folders.map((f) => f.id)), [folders]);

  const { folderDecksMap, standaloneDecks } = useMemo(() => {
    const map = new Map<string, LibraryDeck[]>();
    folders.forEach((f) => map.set(f.id, []));
    const standalone: LibraryDeck[] = [];
    for (const dk of decks) {
      if (dk.folderId && validFolderIdSet.has(dk.folderId)) {
        map.get(dk.folderId)!.push(dk);
      } else {
        standalone.push(dk);
      }
    }
    return { folderDecksMap: map, standaloneDecks: standalone };
  }, [decks, folders, validFolderIdSet]);

  const displayedRootItems = useMemo<RootLibraryItem[]>(() => {
    const folderItems: RootLibraryItem[] = folders.map((folder) => {
      const fDecks = sortDecksByOption(folderDecksMap.get(folder.id) || [], prefs.sortBy);
      const totalCards = fDecks.reduce((sum, d) => sum + d.cards.length, 0);
      return {
        type: 'folder',
        key: folderKey(folder.id),
        folder,
        decks: fDecks,
        totalCards
      };
    });

    const deckItems: RootLibraryItem[] = standaloneDecks.map((deck) => ({
      type: 'deck',
      key: deckKey(deck.id!),
      deck
    }));

    // Edit Mode OR Custom sort uses mixedRootOrder (allows decks above folders)
    if (prefs.sortBy === 'custom' || isEditMode) {
      const reconciled = reconcileRootOrder(prefs.mixedRootOrder, folders, standaloneDecks);
      const itemMap = new Map<string, RootLibraryItem>();
      folderItems.forEach((item) => itemMap.set(item.key, item));
      deckItems.forEach((item) => itemMap.set(item.key, item));
      return reconciled.map((k) => itemMap.get(k)!).filter(Boolean);
    }

    // All other sort modes: folders sorted independently ALWAYS above standalone decks
    const sortedFolders = sortFoldersByOption(
      folderItems.filter((i): i is Extract<RootLibraryItem, { type: 'folder' }> => i.type === 'folder'),
      prefs.sortBy
    );
    const sortedDecks = sortDecksByOption(standaloneDecks, prefs.sortBy).map<RootLibraryItem>((deck) => ({
      type: 'deck',
      key: deckKey(deck.id!),
      deck
    }));
    return [...sortedFolders, ...sortedDecks];
  }, [folders, folderDecksMap, standaloneDecks, prefs.sortBy, prefs.mixedRootOrder, isEditMode]);

  const displayedRootItemsRef = useRef(displayedRootItems);
  displayedRootItemsRef.current = displayedRootItems;

  // Helpers to clear pending/timer/auto-scroll
  const clearLongPress = useCallback(() => {
    if (longPressTimerRef.current !== null) {
      window.clearTimeout(longPressTimerRef.current);
      longPressTimerRef.current = null;
    }
    pendingRef.current = null;
  }, []);

  const stopAutoScroll = useCallback(() => {
    autoScrollDirRef.current = 0;
    if (autoScrollRafRef.current !== null) {
      cancelAnimationFrame(autoScrollRafRef.current);
      autoScrollRafRef.current = null;
    }
  }, []);

  const getRootScrollParent = useCallback((): HTMLElement | null => {
    let el = sectionRef.current?.parentElement ?? null;
    while (el) {
      const style = window.getComputedStyle(el);
      if (style.overflowY === 'auto' || style.overflowY === 'scroll') {
        return el;
      }
      el = el.parentElement;
    }
    return null;
  }, []);

  const getScrollParent = useCallback((): HTMLElement | null => {
    if (dragRef.current?.activeScope === 'folder' && folderModalBodyRef.current) {
      return folderModalBodyRef.current;
    }
    return getRootScrollParent();
  }, [getRootScrollParent]);

  const computeDropTarget = useCallback((clientX: number, clientY: number): DropTarget | null => {
    const session = dragRef.current;
    if (!session) return null;

    const isFolderScope = session.activeScope === 'folder';
    const container = isFolderScope ? folderModalBodyRef.current : sectionRef.current;
    if (!container) return null;

    const draggedKeys = new Set(
      session.itemType === 'deck'
        ? session.selectedDeckIds.map((id) => deckKey(id))
        : [session.primaryKey]
    );

    const selector = isFolderScope ? '[data-folder-deck-item]' : '[data-library-item]';
    const nodes = Array.from(container.querySelectorAll<HTMLElement>(selector));
    let fallbackClosest: { key: string; dist: number; position: 'before' | 'after' } | null = null;

    for (const node of nodes) {
      const key = isFolderScope ? node.dataset.folderDeckItem : node.dataset.libraryItem;
      if (!key || draggedKeys.has(key)) continue;
      const rect = node.getBoundingClientRect();

      // Check vertical hit inside this row
      if (clientY >= rect.top && clientY <= rect.bottom) {
        if (!isFolderScope && session.itemType === 'deck' && key.startsWith('folder:')) {
          const zoneTop = rect.top + rect.height * 0.2;
          const zoneBottom = rect.bottom - rect.height * 0.2;
          if (clientY >= zoneTop && clientY <= zoneBottom) {
            return { type: 'into-folder', folderId: key.slice('folder:'.length) };
          }
        }
        const midY = rect.top + rect.height / 2;
        return {
          type: 'reorder',
          targetKey: key,
          position: clientY < midY ? 'before' : 'after'
        };
      }

      const centerY = rect.top + rect.height / 2;
      const dist = Math.abs(clientY - centerY);
      if (!fallbackClosest || dist < fallbackClosest.dist) {
        fallbackClosest = {
          key,
          dist,
          position: clientY < centerY ? 'before' : 'after'
        };
      }
    }

    if (fallbackClosest && clientX >= -40) {
      return {
        type: 'reorder',
        targetKey: fallbackClosest.key,
        position: fallbackClosest.position
      };
    }
    return null;
  }, []);

  const updateAutoScroll = useCallback((clientY: number) => {
    const scrollParent = getScrollParent();
    if (!scrollParent) return;
    const rect = scrollParent.getBoundingClientRect();
    let dir = 0;
    if (clientY < rect.top + AUTO_SCROLL_EDGE_PX) dir = -1;
    else if (clientY > rect.bottom - AUTO_SCROLL_EDGE_PX) dir = 1;

    autoScrollDirRef.current = dir;
    if (dir !== 0 && autoScrollRafRef.current === null) {
      const tick = () => {
        if (autoScrollDirRef.current === 0 || !dragRef.current) {
          autoScrollRafRef.current = null;
          return;
        }
        scrollParent.scrollTop += autoScrollDirRef.current * AUTO_SCROLL_STEP_PX;
        const currentDrag = dragRef.current;
        if (currentDrag) {
          const nextTarget = computeDropTarget(currentDrag.pointerX, currentDrag.pointerY);
          dropTargetRef.current = nextTarget;
          setDropTarget(nextTarget);
        }
        autoScrollRafRef.current = requestAnimationFrame(tick);
      };
      autoScrollRafRef.current = requestAnimationFrame(tick);
    } else if (dir === 0) {
      stopAutoScroll();
    }
  }, [getScrollParent, computeDropTarget, stopAutoScroll]);

  const maybeTransitionFolderDragToRoot = useCallback(
    (session: DragSession, clientX: number, clientY: number): DragSession => {
      if (session.activeScope !== 'folder') return session;
      const modalEl = folderModalRef.current;
      if (!modalEl) return session;
      const rect = modalEl.getBoundingClientRect();
      const isOutside =
        clientX < rect.left - FOLDER_EXIT_BUFFER_PX ||
        clientX > rect.right + FOLDER_EXIT_BUFFER_PX ||
        clientY < rect.top - FOLDER_EXIT_BUFFER_PX ||
        clientY > rect.bottom + FOLDER_EXIT_BUFFER_PX;
      if (!isOutside) return session;

      const nextSession: DragSession = { ...session, activeScope: 'root' };
      dragRef.current = nextSession;
      setDragSession(nextSession);

      if (typeof navigator !== 'undefined' && typeof navigator.vibrate === 'function') {
        try {
          navigator.vibrate(10);
        } catch {}
      }

      const rootScrollParent = getRootScrollParent();
      for (const sec of secondaryTouchesRef.current.values()) {
        sec.scrollParent = rootScrollParent;
      }

      return nextSession;
    },
    [getRootScrollParent]
  );

  const commitDrag = useCallback(() => {
    const session = dragRef.current;
    const target = dropTargetRef.current;
    stopAutoScroll();
    secondaryTouchesRef.current.clear();
    activeScrollTouchIdRef.current = null;
    dragRef.current = null;
    dropTargetRef.current = null;
    setDragSession(null);
    setDropTarget(null);
    lastDragEndTimeRef.current = Date.now();

    if (!session) return;

    const currentFolders = foldersRef.current;
    const currentDecks = decksRef.current;
    const currentPrefs = prefsRef.current;

    // 1) Reorder inside an open folder
    if (session.activeScope === 'folder' && session.originFolderId) {
      if (!target || target.type !== 'reorder') return;
      const visualDecks = openFolderDecksRef.current;
      const baseKeys = visualDecks.map((d) => deckKey(d.id!));
      const draggedSet = new Set(session.selectedDeckIds.map((id) => deckKey(id)));
      const orderedDraggedKeys = baseKeys.filter((k) => draggedSet.has(k));
      const remaining = baseKeys.filter((k) => !draggedSet.has(k));
      const targetIndex = remaining.indexOf(target.targetKey);
      if (targetIndex === -1) return;

      const insertAt = target.position === 'before' ? targetIndex : targetIndex + 1;
      const nextKeys = [
        ...remaining.slice(0, insertAt),
        ...orderedDraggedKeys,
        ...remaining.slice(insertAt)
      ];
      const orderMap = new Map<string, number>();
      nextKeys.forEach((k, idx) => orderMap.set(k.slice('deck:'.length), idx));

      const nextDecks = currentDecks.map((dk) =>
        dk.id && orderMap.has(dk.id) ? { ...dk, order: orderMap.get(dk.id) } : dk
      );
      setDecks(nextDecks);
      updatePrefs({ ...currentPrefs, sortBy: 'custom' });
      return;
    }

    // 2) Dragged out from a folder into the root list
    if (session.activeScope === 'root' && session.originFolderId) {
      // Unmount the hidden folder modal only now that the touch/mouse gesture has ended
      setOpenFolderId(null);
      const moveSet = new Set(session.selectedDeckIds);
      const visualFolderKeys = openFolderDecksRef.current.map((d) => deckKey(d.id!));
      const orderedDraggedKeys = visualFolderKeys.filter((k) => moveSet.has(k.slice('deck:'.length)));
      const fallbackDraggedKeys =
        orderedDraggedKeys.length > 0
          ? orderedDraggedKeys
          : session.selectedDeckIds.map((id) => deckKey(id));
      const count = session.selectedDeckIds.length;

      if (target?.type === 'into-folder') {
        if (target.folderId === session.originFolderId) return;
        const targetFolder = currentFolders.find((f) => f.id === target.folderId);
        if (!targetFolder) return;
        const targetExisting = currentDecks.filter((d) => d.folderId === target.folderId);
        const maxOrder = targetExisting.reduce(
          (max, d) => (typeof d.order === 'number' && d.order > max ? d.order : max),
          -1
        );
        const orderMap = new Map<string, number>();
        fallbackDraggedKeys.forEach((k, idx) => {
          orderMap.set(k.slice('deck:'.length), maxOrder + 1 + idx);
        });
        const nextDecks = currentDecks.map((dk) =>
          dk.id && moveSet.has(dk.id)
            ? { ...dk, folderId: target.folderId, order: orderMap.get(dk.id) }
            : dk
        );
        const removedSet = new Set(fallbackDraggedKeys);
        const nextOrder = currentPrefs.mixedRootOrder.filter((k) => !removedSet.has(k));
        setDecks(nextDecks);
        updatePrefs({ ...currentPrefs, mixedRootOrder: nextOrder });
        onShowAlert(
          count > 1
            ? `已將 ${count} 個牌組移至「${targetFolder.name}」`
            : `已移至「${targetFolder.name}」`
        );
        return;
      }

      // Drop onto root list (reorder at target line or append to end)
      const nextDecks = currentDecks.map((dk) =>
        dk.id && moveSet.has(dk.id) ? { ...dk, folderId: null } : dk
      );
      const baseKeys = displayedRootItemsRef.current.map((item) => item.key);
      const draggedSet = new Set(fallbackDraggedKeys);
      const remaining = baseKeys.filter((k) => !draggedSet.has(k));

      let nextOrder: string[];
      if (target?.type === 'reorder') {
        const targetIndex = remaining.indexOf(target.targetKey);
        if (targetIndex === -1) {
          nextOrder = [...remaining, ...fallbackDraggedKeys];
        } else {
          const insertAt = target.position === 'before' ? targetIndex : targetIndex + 1;
          nextOrder = [
            ...remaining.slice(0, insertAt),
            ...fallbackDraggedKeys,
            ...remaining.slice(insertAt)
          ];
        }
      } else {
        nextOrder = [...remaining, ...fallbackDraggedKeys];
      }

      setDecks(nextDecks);
      updatePrefs({ sortBy: 'custom', mixedRootOrder: nextOrder });
      onShowAlert(count > 1 ? `已將 ${count} 個牌組移出資料夾` : '已移出資料夾');
      return;
    }

    // 3) Standard root-level drag (into folder or reorder)
    if (!target) return;

    if (target.type === 'into-folder' && session.itemType === 'deck') {
      const targetFolder = currentFolders.find((f) => f.id === target.folderId);
      if (!targetFolder) return;
      const moveSet = new Set(session.selectedDeckIds);
      const targetExisting = currentDecks.filter((d) => d.folderId === target.folderId);
      const maxOrder = targetExisting.reduce(
        (max, d) => (typeof d.order === 'number' && d.order > max ? d.order : max),
        -1
      );
      const baseKeys = displayedRootItemsRef.current.map((item) => item.key);
      const orderedIds = baseKeys
        .filter((k) => k.startsWith('deck:') && moveSet.has(k.slice('deck:'.length)))
        .map((k) => k.slice('deck:'.length));
      const orderIds = orderedIds.length > 0 ? orderedIds : session.selectedDeckIds;
      const orderMap = new Map<string, number>();
      orderIds.forEach((id, idx) => orderMap.set(id, maxOrder + 1 + idx));

      const nextDecks = currentDecks.map((dk) =>
        dk.id && moveSet.has(dk.id)
          ? { ...dk, folderId: target.folderId, order: orderMap.get(dk.id) }
          : dk
      );
      const removedKeys = new Set(session.selectedDeckIds.map((id) => deckKey(id)));
      const nextOrder = currentPrefs.mixedRootOrder.filter((k) => !removedKeys.has(k));
      setDecks(nextDecks);
      updatePrefs({ ...currentPrefs, mixedRootOrder: nextOrder });
      const count = session.selectedDeckIds.length;
      onShowAlert(
        count > 1
          ? `已將 ${count} 個牌組移入「${targetFolder.name}」`
          : `已移入「${targetFolder.name}」`
      );
      return;
    }

    if (target.type === 'reorder') {
      const baseKeys = displayedRootItemsRef.current.map((item) => item.key);
      const draggedKeys =
        session.itemType === 'deck'
          ? session.selectedDeckIds.map((id) => deckKey(id))
          : [session.primaryKey];
      const draggedSet = new Set(draggedKeys);

      // Keep dragged decks in their visual relative order
      const orderedDraggedKeys = baseKeys.filter((k) => draggedSet.has(k));
      const remaining = baseKeys.filter((k) => !draggedSet.has(k));

      const targetIndex = remaining.indexOf(target.targetKey);
      if (targetIndex === -1) return;

      const insertAt = target.position === 'before' ? targetIndex : targetIndex + 1;
      const nextOrder = [
        ...remaining.slice(0, insertAt),
        ...orderedDraggedKeys,
        ...remaining.slice(insertAt)
      ];

      updatePrefs({ sortBy: 'custom', mixedRootOrder: nextOrder });
    }
  }, [setDecks, updatePrefs, onShowAlert, stopAutoScroll]);

  const startDragSession = useCallback((press: PendingPress) => {
    clearLongPress();
    if (typeof navigator !== 'undefined' && typeof navigator.vibrate === 'function') {
      try {
        navigator.vibrate(12);
      } catch {}
    }
    const session: DragSession = {
      mode: press.mode,
      primaryId: press.primaryId,
      itemType: press.itemType,
      primaryKey: press.key,
      primaryItemId: press.itemId,
      selectedDeckIds: press.itemType === 'deck' ? [press.itemId] : [],
      originFolderId: press.originFolderId,
      activeScope: press.originFolderId ? 'folder' : 'root',
      pointerX: press.startX,
      pointerY: press.startY,
      offsetX: press.startX - press.rect.left,
      offsetY: press.startY - press.rect.top,
      cardWidth: press.rect.width
    };
    dragRef.current = session;
    setDragSession(session);
    const initialTarget = computeDropTarget(press.startX, press.startY);
    dropTargetRef.current = initialTarget;
    setDropTarget(initialTarget);
  }, [clearLongPress, computeDropTarget]);

  // Global touch & mouse listeners while Edit Mode is active
  useEffect(() => {
    if (!isEditMode || isPreview) {
      clearLongPress();
      stopAutoScroll();
      if (dragRef.current) {
        dragRef.current = null;
        dropTargetRef.current = null;
        setDragSession(null);
        setDropTarget(null);
      }
      return;
    }

    const handleMultiTouchSelect = (touch: Touch) => {
      const session = dragRef.current;
      if (!session || session.itemType !== 'deck') return;
      const elements = document.elementsFromPoint(touch.clientX, touch.clientY);
      let key = '';
      if (session.activeScope === 'folder') {
        const hit = elements.find(
          (el) => el instanceof HTMLElement && el.dataset.folderDeckItem
        ) as HTMLElement | undefined;
        if (!hit) return;
        key = hit.dataset.folderDeckItem || '';
      } else {
        const hit = elements.find(
          (el) => el instanceof HTMLElement && el.dataset.libraryItem
        ) as HTMLElement | undefined;
        if (!hit) return;
        key = hit.dataset.libraryItem || '';
      }
      if (!key.startsWith('deck:')) return;
      const tappedDeckId = key.slice('deck:'.length);
      if (!tappedDeckId || tappedDeckId === session.primaryItemId) return;

      const exists = session.selectedDeckIds.includes(tappedDeckId);
      const nextSelected = exists
        ? session.selectedDeckIds.filter((id) => id !== tappedDeckId)
        : [...session.selectedDeckIds, tappedDeckId];

      if (typeof navigator !== 'undefined' && typeof navigator.vibrate === 'function') {
        try {
          navigator.vibrate(8);
        } catch {}
      }
      const nextSession = { ...session, selectedDeckIds: nextSelected };
      dragRef.current = nextSession;
      setDragSession(nextSession);
    };

    const handleWindowTouchStart = (e: TouchEvent) => {
      lastTouchTimeRef.current = Date.now();
      const session = dragRef.current;
      if (!session || session.mode !== 'touch') return;
      // Record newly added secondary fingers: tap = multi-select, swipe = vertical scroll
      let handledSecondary = false;
      const scrollParent = getScrollParent();
      for (let i = 0; i < e.changedTouches.length; i++) {
        const touch = e.changedTouches[i];
        if (touch.identifier !== session.primaryId) {
          secondaryTouchesRef.current.set(touch.identifier, {
            startX: touch.clientX,
            startY: touch.clientY,
            lastY: touch.clientY,
            isScrolling: false,
            scrollParent
          });
          handledSecondary = true;
        }
      }
      if (handledSecondary) {
        e.preventDefault();
      }
    };

    const handleWindowTouchMove = (e: TouchEvent) => {
      const pending = pendingRef.current;
      if (pending && pending.mode === 'touch') {
        const touch = Array.from(e.touches).find((t) => t.identifier === pending.primaryId);
        if (touch) {
          const dist = Math.hypot(touch.clientX - pending.startX, touch.clientY - pending.startY);
          if (dist > CANCEL_MOVE_PX) {
            clearLongPress();
          }
        }
      }

      const session = dragRef.current;
      if (!session || session.mode !== 'touch') return;

      let activeSession = session;
      let shouldPrevent = false;
      let secondaryScrolling = false;

      // 1) Update primary held finger position & transition out of folder if dragged outside modal
      const primaryTouch = Array.from(e.touches).find((t) => t.identifier === session.primaryId);
      if (primaryTouch) {
        shouldPrevent = true;
        activeSession = maybeTransitionFolderDragToRoot(
          {
            ...session,
            pointerX: primaryTouch.clientX,
            pointerY: primaryTouch.clientY
          },
          primaryTouch.clientX,
          primaryTouch.clientY
        );
        dragRef.current = activeSession;
        setDragSession(activeSession);
      }

      // 2) Allow secondary finger(s) to vertically scroll the list underneath the held item
      let didManualScroll = false;
      for (let i = 0; i < e.changedTouches.length; i++) {
        const touch = e.changedTouches[i];
        if (touch.identifier === session.primaryId) continue;
        const sec = secondaryTouchesRef.current.get(touch.identifier);
        if (!sec) continue;
        shouldPrevent = true;

        if (!sec.isScrolling) {
          const dist = Math.hypot(touch.clientX - sec.startX, touch.clientY - sec.startY);
          if (dist > CANCEL_MOVE_PX) {
            sec.isScrolling = true;
            if (activeScrollTouchIdRef.current === null) {
              activeScrollTouchIdRef.current = touch.identifier;
            }
          }
        }

        if (sec.isScrolling) {
          secondaryScrolling = true;
          if (activeScrollTouchIdRef.current === null) {
            activeScrollTouchIdRef.current = touch.identifier;
          }
          if (activeScrollTouchIdRef.current === touch.identifier) {
            const deltaY = sec.lastY - touch.clientY;
            if (deltaY !== 0) {
              if (sec.scrollParent) {
                sec.scrollParent.scrollTop += deltaY;
              } else {
                window.scrollBy(0, deltaY);
              }
              didManualScroll = true;
            }
          }
          sec.lastY = touch.clientY;
        }
      }

      if (!secondaryScrolling) {
        for (const sec of secondaryTouchesRef.current.values()) {
          if (sec.isScrolling) {
            secondaryScrolling = true;
            break;
          }
        }
      }

      if (shouldPrevent) {
        e.preventDefault();
      }

      if (primaryTouch || didManualScroll) {
        const nextTarget = computeDropTarget(activeSession.pointerX, activeSession.pointerY);
        dropTargetRef.current = nextTarget;
        setDropTarget(nextTarget);
      }

      if (secondaryScrolling) {
        stopAutoScroll();
      } else if (primaryTouch) {
        updateAutoScroll(primaryTouch.clientY);
      }
    };

    const handleWindowTouchEnd = (e: TouchEvent) => {
      const pending = pendingRef.current;
      if (pending && pending.mode === 'touch') {
        const endedPrimary = Array.from(e.changedTouches).some((t) => t.identifier === pending.primaryId);
        if (endedPrimary) {
          clearLongPress();
        }
      }

      const session = dragRef.current;
      if (!session || session.mode !== 'touch') return;

      const isCancel = e.type === 'touchcancel';

      // Resolve ended secondary fingers first: quick tap toggles multi-select, scroll swipe does not
      for (let i = 0; i < e.changedTouches.length; i++) {
        const touch = e.changedTouches[i];
        if (touch.identifier === session.primaryId) continue;
        const sec = secondaryTouchesRef.current.get(touch.identifier);
        if (sec) {
          secondaryTouchesRef.current.delete(touch.identifier);
          if (activeScrollTouchIdRef.current === touch.identifier) {
            activeScrollTouchIdRef.current = null;
          }
          if (!isCancel && !sec.isScrolling) {
            handleMultiTouchSelect(touch);
          }
        }
      }

      const primaryEnded = Array.from(e.changedTouches).some((t) => t.identifier === session.primaryId);
      if (primaryEnded || e.touches.length === 0) {
        commitDrag();
      }
    };

    const handleWindowMouseMove = (e: MouseEvent) => {
      const pending = pendingRef.current;
      if (pending && pending.mode === 'mouse') {
        const dist = Math.hypot(e.clientX - pending.startX, e.clientY - pending.startY);
        if (dist > CANCEL_MOVE_PX) {
          clearLongPress();
        }
      }

      const session = dragRef.current;
      if (!session || session.mode !== 'mouse') return;

      e.preventDefault();
      const nextSession = maybeTransitionFolderDragToRoot(
        {
          ...session,
          pointerX: e.clientX,
          pointerY: e.clientY
        },
        e.clientX,
        e.clientY
      );
      dragRef.current = nextSession;
      setDragSession(nextSession);

      const nextTarget = computeDropTarget(e.clientX, e.clientY);
      dropTargetRef.current = nextTarget;
      setDropTarget(nextTarget);
      updateAutoScroll(e.clientY);
    };

    const handleWindowMouseUp = () => {
      if (pendingRef.current?.mode === 'mouse') {
        clearLongPress();
      }
      if (dragRef.current?.mode === 'mouse') {
        commitDrag();
      }
    };

    const handleResetOrphanedDrag = () => {
      clearLongPress();
      if (dragRef.current) {
        const wasFromFolder = Boolean(dragRef.current.originFolderId && dragRef.current.activeScope === 'root');
        stopAutoScroll();
        secondaryTouchesRef.current.clear();
        activeScrollTouchIdRef.current = null;
        dragRef.current = null;
        dropTargetRef.current = null;
        setDragSession(null);
        setDropTarget(null);
        if (wasFromFolder) {
          setOpenFolderId(null);
        }
      }
    };

    const handleVisibilityChange = () => {
      if (document.hidden) {
        handleResetOrphanedDrag();
      }
    };

    window.addEventListener('touchstart', handleWindowTouchStart, { passive: false });
    window.addEventListener('touchmove', handleWindowTouchMove, { passive: false });
    window.addEventListener('touchend', handleWindowTouchEnd);
    window.addEventListener('touchcancel', handleWindowTouchEnd);
    window.addEventListener('mousemove', handleWindowMouseMove);
    window.addEventListener('mouseup', handleWindowMouseUp);
    window.addEventListener('blur', handleResetOrphanedDrag);
    document.addEventListener('visibilitychange', handleVisibilityChange);

    return () => {
      window.removeEventListener('touchstart', handleWindowTouchStart);
      window.removeEventListener('touchmove', handleWindowTouchMove);
      window.removeEventListener('touchend', handleWindowTouchEnd);
      window.removeEventListener('touchcancel', handleWindowTouchEnd);
      window.removeEventListener('mousemove', handleWindowMouseMove);
      window.removeEventListener('mouseup', handleWindowMouseUp);
      window.removeEventListener('blur', handleResetOrphanedDrag);
      document.removeEventListener('visibilitychange', handleVisibilityChange);
      secondaryTouchesRef.current.clear();
      activeScrollTouchIdRef.current = null;
      clearLongPress();
      stopAutoScroll();
    };
  }, [isEditMode, isPreview, clearLongPress, stopAutoScroll, getScrollParent, maybeTransitionFolderDragToRoot, computeDropTarget, updateAutoScroll, commitDrag]);

  const beginItemTouchStart = (
    e: React.TouchEvent<HTMLDivElement>,
    itemType: 'deck' | 'folder',
    itemId: string,
    key: string,
    originFolderId: string | null = null
  ) => {
    if (!isEditMode || dragRef.current) return;
    if (e.touches.length !== 1) return;
    lastTouchTimeRef.current = Date.now();
    const touch = e.touches[0];
    const targetEl = e.target as HTMLElement;
    if (targetEl.closest('button')) return;
    const isGrip = Boolean(targetEl.closest('[data-drag-handle]'));
    const rect = e.currentTarget.getBoundingClientRect();

    const press: PendingPress = {
      mode: 'touch',
      primaryId: touch.identifier,
      startX: touch.clientX,
      startY: touch.clientY,
      key,
      itemType,
      itemId,
      originFolderId,
      rect
    };

    if (isGrip) {
      e.preventDefault();
      startDragSession(press);
      return;
    }

    clearLongPress();
    pendingRef.current = press;
    longPressTimerRef.current = window.setTimeout(() => {
      if (pendingRef.current === press) {
        startDragSession(press);
      }
    }, LONG_PRESS_MS);
  };

  const beginItemMouseDown = (
    e: React.MouseEvent<HTMLDivElement>,
    itemType: 'deck' | 'folder',
    itemId: string,
    key: string,
    originFolderId: string | null = null
  ) => {
    if (!isEditMode || dragRef.current || e.button !== 0) return;
    if (Date.now() - lastTouchTimeRef.current < 600) return;
    const targetEl = e.target as HTMLElement;
    if (targetEl.closest('button')) return;
    const isGrip = Boolean(targetEl.closest('[data-drag-handle]'));
    const rect = e.currentTarget.getBoundingClientRect();

    const press: PendingPress = {
      mode: 'mouse',
      primaryId: -1,
      startX: e.clientX,
      startY: e.clientY,
      key,
      itemType,
      itemId,
      originFolderId,
      rect
    };

    if (isGrip) {
      e.preventDefault();
      startDragSession(press);
      return;
    }

    clearLongPress();
    pendingRef.current = press;
    longPressTimerRef.current = window.setTimeout(() => {
      if (pendingRef.current === press) {
        startDragSession(press);
      }
    }, LONG_PRESS_MS);
  };

  // --- CRUD Actions ---
  const handleCreateFolder = () => {
    onShowPrompt('請輸入新資料夾名稱：', (input) => {
      const name = input.trim();
      if (!name) {
        onShowAlert('資料夾名稱不可為空');
        return;
      }
      const newFolder: DeckFolder = {
        id: generateId(),
        name,
        createdAt: getTimestamp()
      };
      const nextFolders = [...folders, newFolder];
      updateFolders(nextFolders);
      // Add new folder to custom mixed order cleanly if currently custom
      if (prefs.sortBy === 'custom') {
        updatePrefs({
          ...prefs,
          mixedRootOrder: [folderKey(newFolder.id), ...prefs.mixedRootOrder]
        });
      }
      onShowAlert(`已建立資料夾「${name}」`);
    }, { submitText: '建立', inputType: 'text' });
  };

  const handleRenameFolder = (folder: DeckFolder) => {
    onShowPrompt(`將「${folder.name}」重新命名為：`, (input) => {
      const name = input.trim();
      if (!name) {
        onShowAlert('資料夾名稱不可為空');
        return;
      }
      const nextFolders = folders.map((f) => (f.id === folder.id ? { ...f, name } : f));
      updateFolders(nextFolders);
      onShowAlert('已更新資料夾名稱');
    }, { submitText: '儲存', inputType: 'text', defaultValue: folder.name });
  };

  const handleRenameDeck = (deck: LibraryDeck) => {
    onShowPrompt(`將「${deck.title}」重新命名為：`, (input) => {
      const title = input.trim();
      if (!title) {
        onShowAlert('牌組名稱不可為空');
        return;
      }
      const nextDecks = decks.map((d) => (d.id === deck.id ? { ...d, title } : d));
      setDecks(nextDecks);
      onShowAlert('已更新牌組名稱');
    }, { submitText: '儲存', inputType: 'text', defaultValue: deck.title });
  };

  const handleSelectSort = (option: LibrarySortOption) => {
    setIsSortOpen(false);
    if (option === 'custom') {
      const currentKeys = displayedRootItems.map((i) => i.key);
      updatePrefs({ sortBy: 'custom', mixedRootOrder: currentKeys });
    } else {
      updatePrefs({ ...prefs, sortBy: option });
    }
  };

  const handleToggleEditMode = () => {
    setIsSortOpen(false);
    if (!isEditMode) {
      // Snapshot current visual order so entering Edit Mode never causes a jump
      const snapshotKeys = displayedRootItems.map((item) => item.key);
      updatePrefs({ ...prefs, mixedRootOrder: snapshotKeys });
      setIsEditMode(true);
    } else {
      setIsEditMode(false);
    }
  };

  const handleRemoveDeck = (deckId: string) => {
    onShowPrompt('確認要刪除此匯入的排組？', () => {
      const nextDecks = decks.filter((d) => d.id !== deckId);
      setDecks(nextDecks);
      const nextOrder = prefs.mixedRootOrder.filter((k) => k !== deckKey(deckId));
      if (nextOrder.length !== prefs.mixedRootOrder.length) {
        updatePrefs({ ...prefs, mixedRootOrder: nextOrder });
      }
      onShowAlert('已刪除匯入的排組');
    }, { submitText: '刪除', isDanger: true, requireInput: false });
  };

  const handleDeleteFolderKeepDecks = (folder: DeckFolder) => {
    const nextDecks = decks.map((d) => (d.folderId === folder.id ? { ...d, folderId: null } : d));
    const nextFolders = folders.filter((f) => f.id !== folder.id);
    const nextOrder = prefs.mixedRootOrder.filter((k) => k !== folderKey(folder.id));
    setDecks(nextDecks);
    updateFolders(nextFolders);
    updatePrefs({ ...prefs, mixedRootOrder: nextOrder });
    if (openFolderId === folder.id) setOpenFolderId(null);
    setDeleteFolderTarget(null);
    setIsDeleteArmed(false);
    onShowAlert('已刪除資料夾，內含牌組已移回外層');
  };

  const handleDeleteFolderWithDecks = (folder: DeckFolder) => {
    const removedDeckKeys = new Set(
      decks.filter((d) => d.folderId === folder.id).map((d) => deckKey(d.id!))
    );
    const nextDecks = decks.filter((d) => d.folderId !== folder.id);
    const nextFolders = folders.filter((f) => f.id !== folder.id);
    const nextOrder = prefs.mixedRootOrder.filter(
      (k) => k !== folderKey(folder.id) && !removedDeckKeys.has(k)
    );
    setDecks(nextDecks);
    updateFolders(nextFolders);
    updatePrefs({ ...prefs, mixedRootOrder: nextOrder });
    if (openFolderId === folder.id) setOpenFolderId(null);
    setDeleteFolderTarget(null);
    setIsDeleteArmed(false);
    onShowAlert(removedDeckKeys.size > 0 ? '已刪除資料夾與內含牌組' : '已刪除資料夾');
  };

  const openFolder = openFolderId ? folders.find((f) => f.id === openFolderId) || null : null;
  const openFolderDecks = openFolder
    ? sortDecksByOption(folderDecksMap.get(openFolder.id) || [], prefs.sortBy)
    : [];
  openFolderDecksRef.current = openFolderDecks;
  const deleteFolderDecksCount = deleteFolderTarget
    ? (folderDecksMap.get(deleteFolderTarget.id) || []).length
    : 0;

  // Floating drag preview label
  const floatingPreview = useMemo(() => {
    if (!dragSession) return null;
    if (dragSession.itemType === 'folder') {
      const f = folders.find((x) => x.id === dragSession.primaryItemId);
      if (!f) return null;
      const count = (folderDecksMap.get(f.id) || []).length;
      return { isFolder: true as const, title: f.name, subtitle: `${count} 個牌組`, badgeCount: 1 };
    }
    const d = decks.find((x) => x.id === dragSession.primaryItemId);
    if (!d) return null;
    return {
      isFolder: false as const,
      title: d.title,
      subtitle: `${d.cards.length} 題`,
      badgeCount: dragSession.selectedDeckIds.length
    };
  }, [dragSession, folders, decks, folderDecksMap]);

  const draggedKeySet = useMemo(() => {
    if (!dragSession) return new Set<string>();
    return new Set(
      dragSession.itemType === 'deck'
        ? dragSession.selectedDeckIds.map((id) => deckKey(id))
        : [dragSession.primaryKey]
    );
  }, [dragSession]);

  return (
    <div ref={sectionRef} className="mb-6">
      {/* Heading + 3 Action Buttons */}
      <div className="flex items-center justify-between gap-2 mb-3 border-b pb-2">
        <h3 className="font-bold text-gray-700 whitespace-nowrap shrink-0">匯入的牌組</h3>

        <div className="flex items-center gap-1.5 shrink-0">
          <button
            type="button"
            onClick={handleCreateFolder}
            title="新增資料夾"
            className="flex items-center gap-1 text-xs font-medium px-2 py-1.5 rounded-lg bg-amber-50 hover:bg-amber-100 text-amber-700 border border-amber-200/70 transition"
          >
            <FolderPlus size={14} />
            <span>資料夾</span>
          </button>

          <div ref={sortMenuRef} className="relative">
            <button
              type="button"
              onClick={() => setIsSortOpen((open) => !open)}
              aria-expanded={isSortOpen}
              title="排序"
              className="flex items-center gap-1 text-xs font-medium px-2 py-1.5 rounded-lg bg-gray-100 hover:bg-gray-200 text-gray-700 transition"
            >
              <ArrowUpDown size={14} />
              <span>排序</span>
            </button>

            <AnimatePresence>
              {isSortOpen && (
                <motion.div
                  initial={{ opacity: 0, y: -4, scale: 0.96 }}
                  animate={{ opacity: 1, y: 0, scale: 1 }}
                  exit={{ opacity: 0, y: -4, scale: 0.96 }}
                  transition={{ duration: 0.14, ease: VIEW_EASE }}
                  className="absolute right-0 mt-1.5 w-48 bg-white border border-gray-200 rounded-xl shadow-xl z-40 overflow-hidden py-1"
                >
                  {SORT_OPTIONS.map((opt) => {
                    const active = prefs.sortBy === opt.value;
                    return (
                      <button
                        key={opt.value}
                        type="button"
                        onClick={() => handleSelectSort(opt.value)}
                        className={`w-full text-left px-3 py-2 text-xs flex items-center justify-between gap-2 transition ${
                          active
                            ? 'bg-blue-50 text-blue-700 font-bold'
                            : 'text-gray-700 hover:bg-gray-50'
                        }`}
                      >
                        <span>{opt.label}</span>
                        {active && <Check size={14} className="shrink-0" />}
                      </button>
                    );
                  })}
                </motion.div>
              )}
            </AnimatePresence>
          </div>

          <button
            type="button"
            onClick={handleToggleEditMode}
            className={`flex items-center gap-1 text-xs font-medium px-2.5 py-1.5 rounded-lg transition ${
              isEditMode
                ? 'bg-blue-600 hover:bg-blue-700 text-white font-bold shadow-sm'
                : 'bg-gray-100 hover:bg-gray-200 text-gray-700'
            }`}
          >
            {isEditMode ? (
              <>
                <Check size={14} />
                <span>完成</span>
              </>
            ) : (
              <>
                <Pencil size={13} />
                <span>編輯</span>
              </>
            )}
          </button>
        </div>
      </div>

      {/* Edit Mode Hint Banner */}
      <AnimatePresence initial={false}>
        {isEditMode && (
          <motion.div
            initial={{ opacity: 0, height: 0, marginBottom: 0 }}
            animate={{ opacity: 1, height: 'auto', marginBottom: 10 }}
            exit={{ opacity: 0, height: 0, marginBottom: 0 }}
            transition={{ duration: 0.18, ease: VIEW_EASE }}
            className="overflow-hidden"
          >
            <div className="text-xs text-blue-700 bg-blue-50 border border-blue-200/80 rounded-xl px-3 py-2">
              長按拖曳可排序或移入資料夾；點擊資料夾可編輯內部順序，拖曳時另一指點擊可多選、滑動可捲動
            </div>
          </motion.div>
        )}
      </AnimatePresence>

      {/* Main List */}
      <div className={`flex flex-col gap-3 ${dragSession ? 'select-none' : ''}`}>
        {displayedRootItems.length === 0 && (
          <div className="text-sm text-gray-400">尚無匯入牌組</div>
        )}

        {displayedRootItems.map((item) => {
          const isRootDragActive = dragSession?.activeScope === 'root';
          const isBeingDragged = draggedKeySet.has(item.key);
          const showInsertBefore =
            isRootDragActive &&
            dropTarget?.type === 'reorder' &&
            dropTarget.targetKey === item.key &&
            dropTarget.position === 'before';
          const showInsertAfter =
            isRootDragActive &&
            dropTarget?.type === 'reorder' &&
            dropTarget.targetKey === item.key &&
            dropTarget.position === 'after';

          if (item.type === 'folder') {
            const { folder, decks: fDecks, totalCards } = item;
            const isDropInto =
              isRootDragActive &&
              dropTarget?.type === 'into-folder' &&
              dropTarget.folderId === folder.id;

            return (
              <div key={item.key} className="relative">
                {showInsertBefore && (
                  <div className="h-1 bg-blue-500 rounded-full mb-1.5 shadow-sm" />
                )}
                <div
                  data-library-item={item.key}
                  onTouchStart={(e) => beginItemTouchStart(e, 'folder', folder.id, item.key)}
                  onMouseDown={(e) => beginItemMouseDown(e, 'folder', folder.id, item.key)}
                  onClick={() => {
                    if (dragRef.current || Date.now() - lastDragEndTimeRef.current < 350) return;
                    setOpenFolderId(folder.id);
                  }}
                  className={`rounded-xl p-4 shadow-sm flex items-center justify-between gap-3 transition-all duration-150 ${
                    isDropInto
                      ? 'bg-blue-50 border-2 border-blue-500 ring-2 ring-blue-300/60 scale-[1.02]'
                      : isEditMode
                        ? 'bg-amber-50/80 border border-dashed border-amber-300 hover:bg-amber-100/70 cursor-pointer select-none'
                        : 'bg-amber-50/70 border border-amber-200/90 hover:bg-amber-100/70 cursor-pointer'
                  } ${isBeingDragged ? 'opacity-35 scale-[0.98]' : ''}`}
                >
                  <div className="flex items-center gap-3 min-w-0 flex-1">
                    {isEditMode && (
                      <div
                        data-drag-handle="true"
                        className="shrink-0 text-amber-500/80 p-1 -ml-1 touch-none cursor-grab active:cursor-grabbing"
                      >
                        <GripVertical size={18} />
                      </div>
                    )}
                    <div className="w-9 h-9 shrink-0 rounded-xl bg-amber-100 text-amber-600 flex items-center justify-center">
                      <Folder size={18} />
                    </div>
                    <div className="flex flex-col min-w-0">
                      <div className="font-bold text-gray-800 truncate">{folder.name}</div>
                      <div className="text-xs text-amber-700/80 mt-0.5">
                        {fDecks.length} 個牌組 · 共 {totalCards} 題
                      </div>
                    </div>
                  </div>

                  {isDropInto ? (
                    <span className="shrink-0 text-[11px] font-bold px-2.5 py-1 rounded-full bg-blue-600 text-white whitespace-nowrap">
                      放開加入資料夾
                    </span>
                  ) : isEditMode ? (
                    <button
                      type="button"
                      aria-label="重新命名資料夾"
                      title="重新命名"
                      onClick={(e) => {
                        e.stopPropagation();
                        handleRenameFolder(folder);
                      }}
                      className="shrink-0 p-2 bg-amber-100 text-amber-700 rounded-full hover:bg-amber-200 transition"
                    >
                      <Pencil size={15} />
                    </button>
                  ) : (
                    <div className="flex items-center gap-1.5 shrink-0">
                      <button
                        type="button"
                        aria-label="刪除資料夾"
                        onClick={(e) => {
                          e.stopPropagation();
                          setDeleteFolderTarget(folder);
                        }}
                        className="p-2 bg-red-100/80 text-red-600 rounded-full hover:bg-red-200 transition"
                      >
                        <Trash2 size={15} />
                      </button>
                      <ChevronRight size={18} className="text-amber-500/80" />
                    </div>
                  )}
                </div>
                {showInsertAfter && (
                  <div className="h-1 bg-blue-500 rounded-full mt-1.5 shadow-sm" />
                )}
              </div>
            );
          }

          // Standalone Deck
          const { deck: dk } = item;
          return (
            <div key={item.key} className="relative">
              {showInsertBefore && (
                <div className="h-1 bg-blue-500 rounded-full mb-1.5 shadow-sm" />
              )}
              <div
                data-library-item={item.key}
                onTouchStart={(e) => beginItemTouchStart(e, 'deck', dk.id!, item.key)}
                onMouseDown={(e) => beginItemMouseDown(e, 'deck', dk.id!, item.key)}
                className={`bg-white rounded-xl p-4 shadow-sm flex items-center justify-between gap-3 transition-all duration-150 ${
                  isEditMode
                    ? 'border border-dashed border-gray-300 cursor-grab select-none'
                    : 'border'
                } ${isBeingDragged ? 'opacity-35 scale-[0.98]' : ''}`}
              >
                <div className="flex items-center gap-2.5 min-w-0 flex-1">
                  {isEditMode && (
                    <div
                      data-drag-handle="true"
                      className="shrink-0 text-gray-400 p-1 -ml-1 touch-none cursor-grab active:cursor-grabbing"
                    >
                      <GripVertical size={18} />
                    </div>
                  )}
                  <div className="flex flex-col min-w-0">
                    <div className="font-bold truncate">
                      {dk.title}{' '}
                      <span className="text-xs text-gray-400 font-normal ml-1">({dk.cards.length})</span>
                    </div>
                    {dk.importedAt && <div className="text-xs text-gray-400 mt-1">{dk.importedAt}</div>}
                  </div>
                </div>

                {isEditMode ? (
                  <button
                    type="button"
                    aria-label="重新命名牌組"
                    title="重新命名"
                    onClick={(e) => {
                      e.stopPropagation();
                      handleRenameDeck(dk);
                    }}
                    className="shrink-0 p-2 bg-gray-100 text-gray-600 rounded-full hover:bg-gray-200 transition"
                  >
                    <Pencil size={16} />
                  </button>
                ) : (
                  <div className="flex gap-2 shrink-0">
                    <button
                      type="button"
                      onClick={() => onStartQuiz(dk)}
                      className="p-2 bg-blue-100 text-blue-600 rounded-full hover:bg-blue-200 transition"
                    >
                      <Play size={16} />
                    </button>
                    <button
                      type="button"
                      onClick={() => onExportDeck(dk)}
                      className="p-2 bg-gray-100 text-gray-600 rounded-full hover:bg-gray-200 transition"
                    >
                      <Download size={16} />
                    </button>
                    <button
                      type="button"
                      onClick={() => handleRemoveDeck(dk.id!)}
                      className="p-2 bg-red-100 text-red-600 rounded-full hover:bg-red-200 transition"
                    >
                      <Trash2 size={16} />
                    </button>
                  </div>
                )}
              </div>
              {showInsertAfter && (
                <div className="h-1 bg-blue-500 rounded-full mt-1.5 shadow-sm" />
              )}
            </div>
          );
        })}
      </div>

      {/* Floating Drag Preview Card (Portal to body so fixed coords match viewport accurately) */}
      {!isPreview &&
        dragSession &&
        floatingPreview &&
        typeof document !== 'undefined' &&
        createPortal(
          <div
            aria-hidden="true"
            className="fixed top-0 left-0 z-[90] pointer-events-none"
            style={{
              width: Math.max(220, Math.min(dragSession.cardWidth, 380)),
              transform: `translate3d(${dragSession.pointerX - dragSession.offsetX}px, ${
                dragSession.pointerY - dragSession.offsetY
              }px, 0) scale(1.03)`
            }}
          >
            {floatingPreview.badgeCount > 1 && (
              <div className="absolute -bottom-1.5 left-2 right-2 h-full rounded-xl bg-white/90 border border-gray-200 shadow-lg -z-10" />
            )}
            <div
              className={`rounded-xl p-4 shadow-2xl border-2 flex items-center gap-3 opacity-95 ${
                floatingPreview.isFolder
                  ? 'bg-amber-50 border-amber-400'
                  : 'bg-white border-blue-400'
              }`}
            >
              {floatingPreview.isFolder && (
                <div className="w-8 h-8 shrink-0 rounded-lg bg-amber-100 text-amber-600 flex items-center justify-center">
                  <Folder size={17} />
                </div>
              )}
              <div className="min-w-0 flex-1">
                <div className="font-bold text-gray-800 truncate">{floatingPreview.title}</div>
                <div className="text-xs text-gray-500 mt-0.5">{floatingPreview.subtitle}</div>
              </div>
              {floatingPreview.badgeCount > 1 && (
                <span className="absolute -top-2.5 -right-2.5 min-w-[26px] h-[26px] px-1.5 rounded-full bg-blue-600 text-white text-xs font-bold flex items-center justify-center shadow-md ring-2 ring-white">
                  {floatingPreview.badgeCount}
                </span>
              )}
            </div>
          </div>,
          document.body
        )}

      {/* Folder Content Modal */}
      {!isPreview &&
        typeof document !== 'undefined' &&
        createPortal(
          <AnimatePresence>
            {openFolder && !deleteFolderTarget && (() => {
              const isFolderHiddenForDrag = Boolean(
                dragSession && dragSession.originFolderId && dragSession.activeScope === 'root'
              );
              return (
              <motion.div
                initial={{ opacity: 0 }}
                animate={{ opacity: isFolderHiddenForDrag ? 0 : 1 }}
                exit={{ opacity: 0 }}
                transition={{ duration: isFolderHiddenForDrag ? 0.12 : 0.18 }}
                onClick={() => {
                  if (dragRef.current) return;
                  setOpenFolderId(null);
                }}
                className={`fixed inset-0 z-40 bg-black/40 backdrop-blur-sm flex items-center justify-center p-4 ${
                  isFolderHiddenForDrag ? 'pointer-events-none' : ''
                }`}
              >
                <motion.div
                  ref={folderModalRef}
                  initial={{ scale: 0.95, opacity: 0 }}
                  animate={{ scale: isFolderHiddenForDrag ? 0.96 : 1, opacity: isFolderHiddenForDrag ? 0 : 1 }}
                  exit={{ scale: 0.95, opacity: 0 }}
                  transition={{ duration: isFolderHiddenForDrag ? 0.12 : 0.18, ease: VIEW_EASE }}
                  onClick={(e) => e.stopPropagation()}
                  className={`bg-white rounded-2xl shadow-2xl w-full max-w-sm max-h-[80vh] flex flex-col overflow-hidden ${
                    isFolderHiddenForDrag ? 'pointer-events-none' : ''
                  }`}
                >
                  {/* Modal Header */}
                  <div className="p-4 border-b bg-amber-50/70 flex items-center justify-between gap-2">
                    <div className="flex items-center gap-2.5 min-w-0 flex-1">
                      <div className="w-9 h-9 shrink-0 rounded-xl bg-amber-100 text-amber-600 flex items-center justify-center">
                        <Folder size={18} />
                      </div>
                      <div className="min-w-0">
                        <div className="font-bold text-gray-800 truncate">{openFolder.name}</div>
                        <div className="text-xs text-amber-700/80">
                          {openFolderDecks.length} 個牌組 · 共{' '}
                          {openFolderDecks.reduce((sum, d) => sum + d.cards.length, 0)} 題
                        </div>
                      </div>
                    </div>
                    <div className="flex items-center gap-1 shrink-0">
                      <button
                        type="button"
                        aria-label="重新命名資料夾"
                        onClick={() => handleRenameFolder(openFolder)}
                        className="p-2 text-gray-500 hover:bg-amber-100 rounded-full transition"
                      >
                        <Pencil size={15} />
                      </button>
                      <button
                        type="button"
                        aria-label="關閉"
                        onClick={() => setOpenFolderId(null)}
                        className="p-2 text-gray-500 hover:bg-amber-100 rounded-full transition"
                      >
                        <X size={18} />
                      </button>
                    </div>
                  </div>

                  {/* Modal Body */}
                  <div
                    ref={folderModalBodyRef}
                    className={`p-4 overflow-y-auto flex-1 flex flex-col gap-2.5 ${
                      dragSession ? 'select-none' : ''
                    }`}
                  >
                    {isEditMode && (
                      <div className="text-xs text-blue-700 bg-blue-50 border border-blue-200/80 rounded-xl px-3 py-2">
                        長按拖曳可排序；拖出視窗外可移回主清單或移至其他資料夾
                      </div>
                    )}
                    {openFolderDecks.length === 0 ? (
                      <div className="text-center py-8 text-sm text-gray-400">
                        此資料夾目前沒有牌組
                      </div>
                    ) : (
                      openFolderDecks.map((dk) => {
                        const dkKey = deckKey(dk.id!);
                        const isFolderDragActive = dragSession?.activeScope === 'folder';
                        const isBeingDragged = draggedKeySet.has(dkKey);
                        const showInsertBefore =
                          isFolderDragActive &&
                          dropTarget?.type === 'reorder' &&
                          dropTarget.targetKey === dkKey &&
                          dropTarget.position === 'before';
                        const showInsertAfter =
                          isFolderDragActive &&
                          dropTarget?.type === 'reorder' &&
                          dropTarget.targetKey === dkKey &&
                          dropTarget.position === 'after';

                        return (
                          <div key={dk.id} className="relative">
                            {showInsertBefore && (
                              <div className="h-1 bg-blue-500 rounded-full mb-1.5 shadow-sm" />
                            )}
                            <div
                              data-folder-deck-item={dkKey}
                              onTouchStart={(e) =>
                                beginItemTouchStart(e, 'deck', dk.id!, dkKey, openFolder.id)
                              }
                              onMouseDown={(e) =>
                                beginItemMouseDown(e, 'deck', dk.id!, dkKey, openFolder.id)
                              }
                              className={`rounded-xl p-3 flex items-center justify-between gap-2 transition-all duration-150 ${
                                isEditMode
                                  ? 'bg-white border border-dashed border-gray-300 cursor-grab select-none shadow-sm'
                                  : 'bg-gray-50 border'
                              } ${isBeingDragged ? 'opacity-35 scale-[0.98]' : ''}`}
                            >
                              <div className="flex items-center gap-2 min-w-0 flex-1">
                                {isEditMode && (
                                  <div
                                    data-drag-handle="true"
                                    className="shrink-0 text-gray-400 p-1 -ml-1 touch-none cursor-grab active:cursor-grabbing"
                                  >
                                    <GripVertical size={17} />
                                  </div>
                                )}
                                <div className="flex flex-col min-w-0 flex-1">
                                  <div className="font-bold text-sm text-gray-800 truncate">
                                    {dk.title}{' '}
                                    <span className="text-xs text-gray-400 font-normal ml-0.5">
                                      ({dk.cards.length})
                                    </span>
                                  </div>
                                  {dk.importedAt && (
                                    <div className="text-[11px] text-gray-400 mt-0.5">
                                      {dk.importedAt}
                                    </div>
                                  )}
                                </div>
                              </div>

                              {isEditMode ? (
                                <button
                                  type="button"
                                  aria-label="重新命名牌組"
                                  title="重新命名"
                                  onClick={(e) => {
                                    e.stopPropagation();
                                    handleRenameDeck(dk);
                                  }}
                                  className="shrink-0 p-2 bg-gray-100 text-gray-600 rounded-full hover:bg-gray-200 transition"
                                >
                                  <Pencil size={15} />
                                </button>
                              ) : (
                                <div className="flex items-center gap-1.5 shrink-0">
                                  <button
                                    type="button"
                                    title="開始測驗"
                                    onClick={() => {
                                      setOpenFolderId(null);
                                      onStartQuiz(dk);
                                    }}
                                    className="p-2 bg-blue-100 text-blue-600 rounded-full hover:bg-blue-200 transition"
                                  >
                                    <Play size={14} />
                                  </button>
                                  <button
                                    type="button"
                                    title="複製匯出"
                                    onClick={() => onExportDeck(dk)}
                                    className="p-2 bg-gray-200/80 text-gray-600 rounded-full hover:bg-gray-300 transition"
                                  >
                                    <Download size={14} />
                                  </button>
                                  <button
                                    type="button"
                                    title="刪除牌組"
                                    onClick={() => handleRemoveDeck(dk.id!)}
                                    className="p-2 bg-red-100 text-red-600 rounded-full hover:bg-red-200 transition"
                                  >
                                    <Trash2 size={14} />
                                  </button>
                                </div>
                              )}
                            </div>
                            {showInsertAfter && (
                              <div className="h-1 bg-blue-500 rounded-full mt-1.5 shadow-sm" />
                            )}
                          </div>
                        );
                      })
                    )}
                  </div>

                  {/* Modal Footer */}
                  <div className="p-3 border-t bg-gray-50 flex justify-between items-center gap-2">
                    <button
                      type="button"
                      onClick={() => setDeleteFolderTarget(openFolder)}
                      className="text-xs font-bold text-red-600 bg-red-100 hover:bg-red-200 px-3 py-2 rounded-lg flex items-center gap-1.5 transition"
                    >
                      <Trash2 size={14} /> 刪除資料夾
                    </button>
                    <button
                      type="button"
                      onClick={() => setOpenFolderId(null)}
                      className="text-xs font-medium text-gray-600 hover:bg-gray-200 px-4 py-2 rounded-lg transition"
                    >
                      關閉
                    </button>
                  </div>
                </motion.div>
              </motion.div>
              );
            })()}
          </AnimatePresence>,
          document.body
        )}

      {/* Two-Tap Delete Folder Modal */}
      {!isPreview &&
        typeof document !== 'undefined' &&
        createPortal(
          <AnimatePresence>
            {deleteFolderTarget && (
              <motion.div
                initial={{ opacity: 0 }}
                animate={{ opacity: 1 }}
                exit={{ opacity: 0 }}
                transition={{ duration: 0.18 }}
                onClick={() => {
                  setDeleteFolderTarget(null);
                  setIsDeleteArmed(false);
                }}
                className="fixed inset-0 z-[45] bg-black/45 backdrop-blur-sm flex items-center justify-center p-4"
              >
                <motion.div
                  initial={{ scale: 0.95, opacity: 0 }}
                  animate={{ scale: 1, opacity: 1 }}
                  exit={{ scale: 0.95, opacity: 0 }}
                  transition={{ duration: 0.18, ease: VIEW_EASE }}
                  onClick={(e) => e.stopPropagation()}
                  className="bg-white rounded-2xl shadow-2xl w-full max-w-sm overflow-hidden"
                >
                  <div className="p-5">
                    <h2 className="text-lg font-bold text-gray-800 mb-2 truncate">
                      刪除資料夾「{deleteFolderTarget.name}」
                    </h2>
                    {deleteFolderDecksCount > 0 ? (
                      <>
                        <p className="text-sm text-gray-500 mb-5">
                          此資料夾內有 <span className="font-bold text-gray-700">{deleteFolderDecksCount}</span> 個牌組，請選擇刪除方式：
                        </p>
                        <div className="flex flex-col gap-2.5">
                          <button
                            type="button"
                            onClick={() => handleDeleteFolderKeepDecks(deleteFolderTarget)}
                            className="w-full py-2.5 px-4 bg-amber-100 hover:bg-amber-200 text-amber-800 font-bold rounded-xl transition"
                          >
                            僅刪除資料夾（保留牌組）
                          </button>
                          <button
                            type="button"
                            onClick={() => {
                              if (!isDeleteArmed) {
                                setIsDeleteArmed(true);
                                return;
                              }
                              handleDeleteFolderWithDecks(deleteFolderTarget);
                            }}
                            className={`w-full py-2.5 px-4 font-bold rounded-xl transition ${
                              isDeleteArmed
                                ? 'bg-red-600 hover:bg-red-700 text-white shadow-md ring-2 ring-red-300'
                                : 'bg-red-100 hover:bg-red-200 text-red-700'
                            }`}
                          >
                            {isDeleteArmed ? '確認刪除？' : '連同牌組刪除'}
                          </button>
                          <button
                            type="button"
                            onClick={() => {
                              setDeleteFolderTarget(null);
                              setIsDeleteArmed(false);
                            }}
                            className="w-full py-2.5 px-4 bg-gray-100 hover:bg-gray-200 text-gray-600 font-medium rounded-xl transition"
                          >
                            取消
                          </button>
                        </div>
                      </>
                    ) : (
                      <>
                        <p className="text-sm text-gray-500 mb-5">此資料夾目前沒有任何牌組。</p>
                        <div className="flex gap-3 justify-end">
                          <button
                            type="button"
                            onClick={() => {
                              setDeleteFolderTarget(null);
                              setIsDeleteArmed(false);
                            }}
                            className="px-4 py-2 font-medium text-gray-600 hover:bg-gray-100 rounded-lg transition"
                          >
                            取消
                          </button>
                          <button
                            type="button"
                            onClick={() => {
                              if (!isDeleteArmed) {
                                setIsDeleteArmed(true);
                                return;
                              }
                              handleDeleteFolderWithDecks(deleteFolderTarget);
                            }}
                            className={`px-4 py-2 font-bold rounded-lg transition ${
                              isDeleteArmed
                                ? 'bg-red-600 hover:bg-red-700 text-white shadow-md ring-2 ring-red-300'
                                : 'bg-red-100 hover:bg-red-200 text-red-700'
                            }`}
                          >
                            {isDeleteArmed ? '確認刪除？' : '刪除'}
                          </button>
                        </div>
                      </>
                    )}
                  </div>
                </motion.div>
              </motion.div>
            )}
          </AnimatePresence>,
          document.body
        )}
    </div>
  );
}
