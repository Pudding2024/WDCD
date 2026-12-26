import React, { useState, useEffect, useLayoutEffect, useRef, useCallback, useMemo } from 'react';
import { createPortal } from 'react-dom';
import { motion, AnimatePresence, MotionConfig, useMotionValue, useTransform, animate } from 'framer-motion';
import { PieChart, Pie, Cell, ResponsiveContainer, Tooltip as RechartsTooltip } from 'recharts';
import { Download, Upload, Copy, MoreVertical, Play, Check, X, ChevronLeft, ChevronRight, List, Trash2, Home as HomeIcon, Layers, BookOpen } from 'lucide-react';
import {
  DeckLibrarySection,
  ensureDeckIds,
  getFolders,
  saveFolders,
  getLibraryPrefs,
  saveLibraryPrefs,
  sanitizeFolders,
  sanitizeLibraryPrefs
} from './components/DeckLibrarySection';

// --- Types ---
interface Tag {
  color?: string;
  name?: string;
}

interface Card {
  front: string;
  back: string;
  note?: string;
  tag?: Tag[];
}

interface Deck {
  id?: string;
  title: string;
  cards: Card[];
  rootTitle?: string;
  rootCards?: Card[];
  importedAt?: string;
  folderId?: string | null;
  order?: number;
}

interface TestRecord {
  id: string; // Unique ID
  sourceDeckTitle: string; // the original imported deck title
  timestamp: string; // YYYY-MM-DD HH:mm:ss
  originalCards: Card[]; // cards used in this specific test
  results: { [cardIndex: number]: boolean }; // true = know, false = don't know
  rootTitle?: string;
  rootCards?: Card[];
}

interface IncompleteQuiz {
  deck: Deck;
  state: { currentIndex: number; answers: { [index: number]: boolean } };
}

type View = 'landing' | 'import' | 'quiz' | 'result' | 'history';

// --- DB/LocalStorage ---
const DB_KEY_DECKS = 'flashcards_decks';
const DB_KEY_HISTORY = 'flashcards_history';
const DB_KEY_INCOMPLETE = 'flashcards_incomplete';

const getDecks = (): Deck[] => JSON.parse(localStorage.getItem(DB_KEY_DECKS) || '[]');
const saveDecks = (decks: Deck[]) => localStorage.setItem(DB_KEY_DECKS, JSON.stringify(decks));

const getHistory = (): TestRecord[] => JSON.parse(localStorage.getItem(DB_KEY_HISTORY) || '[]');
const saveHistory = (history: TestRecord[]) => localStorage.setItem(DB_KEY_HISTORY, JSON.stringify(history));

const generateId = () => Math.random().toString(36).substring(2, 9);
const getTimestamp = () => {
  const d = new Date();
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')} ${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}:${String(d.getSeconds()).padStart(2, '0')}`;
};

const shuffleArray = <T,>(input: T[]): T[] => {
  const arr = [...input];
  for (let i = arr.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [arr[i], arr[j]] = [arr[j], arr[i]];
  }
  return arr;
};

const stripBomAndTrim = (input: string) => input.replace(/^\uFEFF/, '').trim();

const HEX_COLOR_REGEX = /^#([0-9a-fA-F]{3}|[0-9a-fA-F]{4}|[0-9a-fA-F]{6}|[0-9a-fA-F]{8})$/;

const sanitizeTags = (rawTags: unknown): Tag[] | undefined => {
  if (!Array.isArray(rawTags)) return undefined;
  const cleanTags: Tag[] = [];
  for (const item of rawTags) {
    if (!item || typeof item !== 'object' || Array.isArray(item)) continue;
    const candidate = item as Record<string, unknown>;
    const rawColor = typeof candidate.color === 'string' ? candidate.color.trim() : '';
    const rawName = typeof candidate.name === 'string' ? candidate.name.trim() : '';
    const color = HEX_COLOR_REGEX.test(rawColor) ? rawColor : undefined;
    const name = rawName !== '' ? rawName : undefined;
    if (!color && !name) continue;
    const tag: Tag = {};
    if (color) tag.color = color;
    if (name) tag.name = name;
    cleanTags.push(tag);
  }
  return cleanTags.length > 0 ? cleanTags : undefined;
};

const sanitizeCard = (card: unknown): Card | null => {
  if (!card || typeof card !== 'object' || Array.isArray(card)) return null;
  const candidate = card as Record<string, unknown>;
  if (typeof candidate.front !== 'string' || typeof candidate.back !== 'string') return null;
  const clean: Card = { front: candidate.front, back: candidate.back };
  if (typeof candidate.note === 'string') {
    clean.note = candidate.note;
  }
  const cleanTags = sanitizeTags(candidate.tag);
  if (cleanTags) {
    clean.tag = cleanTags;
  }
  return clean;
};

const buildCleanDeckExport = (title: string, cards: Card[]): { title: string; cards: Card[] } => ({
  title,
  cards: cards.map((card) => {
    const clean: Card = { front: card.front, back: card.back };
    if (typeof card.note === 'string') {
      clean.note = card.note;
    }
    const cleanTags = sanitizeTags(card.tag);
    if (cleanTags) {
      clean.tag = cleanTags;
    }
    return clean;
  })
});

const normalizeImportedDeck = (raw: unknown): Deck | null => {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
  const candidate = raw as Record<string, unknown>;
  if (typeof candidate.title !== 'string' || candidate.title.trim() === '' || !Array.isArray(candidate.cards)) {
    return null;
  }
  const cleanCards: Card[] = [];
  for (const item of candidate.cards) {
    const cleanCard = sanitizeCard(item);
    if (!cleanCard) return null;
    cleanCards.push(cleanCard);
  }
  return {
    id: generateId(),
    title: candidate.title,
    cards: cleanCards,
    importedAt: getTimestamp()
  };
};

const copyTextToClipboard = (text: string, successMsg: string, onShowAlert: (msg: string) => void) => {
  if (!navigator.clipboard?.writeText) {
    onShowAlert('此瀏覽器不支援自動複製，請手動複製內容。');
    return;
  }
  navigator.clipboard.writeText(text)
    .then(() => onShowAlert(successMsg))
    .catch(() => onShowAlert('複製失敗，請確認瀏覽器剪貼簿權限。'));
};

const parseIncompleteQuiz = (raw: string | null): IncompleteQuiz | null => {
  if (!raw) return null;
  try {
    const parsed = JSON.parse(raw);
    if (
      !parsed ||
      typeof parsed !== 'object' ||
      !parsed.deck ||
      !Array.isArray(parsed.deck.cards) ||
      parsed.deck.cards.length === 0 ||
      !parsed.state ||
      typeof parsed.state.currentIndex !== 'number' ||
      parsed.state.currentIndex < 0 ||
      parsed.state.currentIndex >= parsed.deck.cards.length ||
      !parsed.state.answers ||
      typeof parsed.state.answers !== 'object'
    ) {
      return null;
    }
    return parsed as IncompleteQuiz;
  } catch {
    return null;
  }
};

const MISTAKE_SUFFIX_REGEX = /(?:\s*\(錯題\)|\s+錯題)+$/;

const stripMistakeSuffix = (title: string): string => {
  const stripped = title.replace(MISTAKE_SUFFIX_REGEX, '').trim();
  return stripped || title;
};

const makeMistakeTitle = (title: string): string => `${stripMistakeSuffix(title)} (錯題)`;

const resolveRootDeck = (record: TestRecord, importedDecks: Deck[]): { rootTitle: string; rootCards: Card[] } => {
  if (Array.isArray(record.rootCards) && record.rootCards.length > record.originalCards.length) {
    return {
      rootTitle: record.rootTitle || stripMistakeSuffix(record.sourceDeckTitle),
      rootCards: record.rootCards
    };
  }

  if (MISTAKE_SUFFIX_REGEX.test(record.sourceDeckTitle)) {
    const baseTitle = stripMistakeSuffix(record.sourceDeckTitle);
    const matched = importedDecks
      .filter((deck) => deck.title === baseTitle && deck.cards.length >= record.originalCards.length)
      .sort((a, b) => b.cards.length - a.cards.length)[0];
    if (matched) {
      return {
        rootTitle: matched.title,
        rootCards: matched.cards
      };
    }
  }

  return {
    rootTitle: record.rootTitle || record.sourceDeckTitle,
    rootCards: record.rootCards || record.originalCards
  };
};

const AXIS_LOCK_PX = 10;
const SWIPE_DIRECTION_RATIO = 1.25;
const SWIPE_DISTANCE_RATIO = 0.35;
const SWIPE_VELOCITY_PX_PER_MS = 0.45;
const VIEW_EASE = [0.32, 0.72, 0, 1] as const;

const INTERACTIVE_SWIPE_BLOCK_SELECTOR =
  'input, textarea, select, button, a, label, summary, [role="button"], [contenteditable="true"], [data-drag-handle], [data-no-swipe="true"], .recharts-wrapper';

const shouldIgnoreSwipeStart = (target: EventTarget | null, boundary: HTMLElement): boolean => {
  if (typeof window !== 'undefined') {
    const selection = window.getSelection();
    if (selection && !selection.isCollapsed) return true;
  }
  let el = target instanceof Element ? target : null;
  while (el && el !== boundary) {
    if (el.matches(INTERACTIVE_SWIPE_BLOCK_SELECTOR)) return true;
    if (el instanceof HTMLElement && el.isContentEditable) return true;
    const style = window.getComputedStyle(el);
    if (
      (style.overflowX === 'auto' || style.overflowX === 'scroll') &&
      el.scrollWidth > el.clientWidth + 1
    ) {
      return true;
    }
    el = el.parentElement;
  }
  return false;
};

interface NavState {
  currentView: View;
  history: View[];
  direction: 1 | -1;
  instant: boolean;
  seq: number;
}

interface TransitionMeta {
  direction: 1 | -1;
  instant: boolean;
}

const viewTransitionVariants = {
  enter: ({ direction, instant }: TransitionMeta) =>
    instant
      ? { x: '0%', zIndex: 20 }
      : direction > 0
        ? { x: '100%', zIndex: 20 }
        : { x: '-28%', zIndex: 10 },
  center: ({ direction, instant }: TransitionMeta) => ({
    x: '0%',
    zIndex: instant || direction > 0 ? 20 : 10,
    transition: instant
      ? { duration: 0 }
      : { duration: direction > 0 ? 0.32 : 0.28, ease: VIEW_EASE },
    transitionEnd: { zIndex: 20 }
  }),
  exit: ({ direction, instant }: TransitionMeta) =>
    instant
      ? { x: '100%', zIndex: 20, transition: { duration: 0 } }
      : direction > 0
        ? { x: '-28%', zIndex: 10, transition: { duration: 0.32, ease: VIEW_EASE } }
        : { x: '100%', zIndex: 20, transition: { duration: 0.28, ease: VIEW_EASE } }
};

const scrimVariants = {
  enter: ({ direction, instant }: TransitionMeta) =>
    instant ? { opacity: 0 } : direction > 0 ? { opacity: 0 } : { opacity: 0.14 },
  center: ({ direction, instant }: TransitionMeta) => ({
    opacity: 0,
    transition: instant
      ? { duration: 0 }
      : { duration: direction > 0 ? 0.32 : 0.28, ease: VIEW_EASE }
  }),
  exit: ({ direction, instant }: TransitionMeta) =>
    instant
      ? { opacity: 0, transition: { duration: 0 } }
      : direction > 0
        ? { opacity: 0.14, transition: { duration: 0.32, ease: VIEW_EASE } }
        : { opacity: 0, transition: { duration: 0.28, ease: VIEW_EASE } }
};

// --- App Component ---
export default function App() {
  const [nav, setNav] = useState<NavState>({
    currentView: 'landing',
    history: [],
    direction: 1,
    instant: false,
    seq: 0
  });
  const currentView = nav.currentView;
  const canGoBack = nav.history.length > 0;
  const previousView = canGoBack ? nav.history[nav.history.length - 1] : null;

  const [activeDeck, setActiveDeck] = useState<Deck | null>(null);
  const [activeTestRecord, setActiveTestRecord] = useState<TestRecord | null>(null);
  const [quizState, setQuizState] = useState<{ currentIndex: number; answers: { [index: number]: boolean } }>({ currentIndex: 0, answers: {} });
  const [historyKey, setHistoryKey] = useState(0);
  const [isSwipeActive, setIsSwipeActive] = useState(false);
  const [pendingQuiz, setPendingQuiz] = useState<IncompleteQuiz | null>(null);
  const [isPendingModalOpen, setIsPendingModalOpen] = useState(false);
  const [quizLeaveAction, setQuizLeaveAction] = useState<'back' | 'home' | null>(null);

  const navRef = useRef(nav);
  navRef.current = nav;

  const viewportRef = useRef<HTMLDivElement | null>(null);
  const viewportWidthRef = useRef(448);
  const isAnimatingSwipeRef = useRef(false);
  const isLibraryEditingRef = useRef(false);
  const isLibraryOverlayOpenRef = useRef(false);
  const isGlobalModalOpenRef = useRef(false);
  const swipeGestureRef = useRef<{
    active: boolean;
    locked: 'h' | 'v' | null;
    startX: number;
    startY: number;
    lastX: number;
    lastTime: number;
    velocityX: number;
    width: number;
  }>({
    active: false,
    locked: null,
    startX: 0,
    startY: 0,
    lastX: 0,
    lastTime: 0,
    velocityX: 0,
    width: 448
  });

  const dragX = useMotionValue(0);
  const underlayX = useTransform(dragX, (value) => {
    const width = viewportWidthRef.current || 1;
    const progress = Math.max(0, Math.min(1, value / width));
    return `${-28 * (1 - progress)}%`;
  });
  const underlayScrimOpacity = useTransform(dragX, (value) => {
    const width = viewportWidthRef.current || 1;
    const progress = Math.max(0, Math.min(1, value / width));
    return 0.14 * (1 - progress);
  });
  const edgeShadowOpacity = useTransform(dragX, (value) => {
    const width = viewportWidthRef.current || 1;
    const progress = Math.max(0, Math.min(1, value / width));
    return 1 - progress * 0.7;
  });

  useEffect(() => {
    const parsed = parseIncompleteQuiz(localStorage.getItem(DB_KEY_INCOMPLETE));
    if (parsed) {
      setPendingQuiz(parsed);
    } else {
      localStorage.removeItem(DB_KEY_INCOMPLETE);
    }
  }, []);

  useEffect(() => {
    if (
      currentView === 'quiz' &&
      activeDeck &&
      activeDeck.cards.length > 0 &&
      quizState.currentIndex < activeDeck.cards.length
    ) {
      const incomplete: IncompleteQuiz = { deck: activeDeck, state: quizState };
      localStorage.setItem(DB_KEY_INCOMPLETE, JSON.stringify(incomplete));
      setPendingQuiz(incomplete);
    }
  }, [activeDeck, quizState, currentView]);

  // Reset drag transform in the exact commit frame after a swipe-back swap
  useLayoutEffect(() => {
    if (nav.instant) {
      dragX.set(0);
      setIsSwipeActive(false);
    }
  }, [nav.seq, nav.instant, dragX]);

  const [toastMessage, setToastMessage] = useState<string | null>(null);
  const [promptConfig, setPromptConfig] = useState<{isOpen: boolean, title: string, onSubmit: (val: string) => void, submitText?: string, inputType?: 'text' | 'textarea', isDanger?: boolean, requireInput?: boolean, defaultValue?: string} | null>(null);

  isGlobalModalOpenRef.current = Boolean(isPendingModalOpen || quizLeaveAction || promptConfig?.isOpen);

  const showAlert = (msg: string) => {
    setToastMessage(msg);
    setTimeout(() => setToastMessage(null), 3000);
  };

  const showPrompt = (title: string, onSubmit: (val: string) => void, options?: { submitText?: string, inputType?: 'text' | 'textarea', isDanger?: boolean, requireInput?: boolean, defaultValue?: string }) => {
    setPromptConfig({ isOpen: true, title, onSubmit, ...options });
  };

  const navigateTo = useCallback((view: View, options?: { replace?: boolean; direction?: 1 | -1 }) => {
    if (isAnimatingSwipeRef.current) return;
    const prev = navRef.current;
    if (prev.currentView === view) return;

    const nextHistory = options?.replace ? prev.history : [...prev.history, prev.currentView];

    setNav({
      currentView: view,
      history: nextHistory,
      direction: options?.direction ?? 1,
      instant: false,
      seq: prev.seq + 1
    });
  }, []);

  const goBack = useCallback(() => {
    if (isAnimatingSwipeRef.current) return;
    const prev = navRef.current;
    if (prev.history.length === 0) return;

    const targetView = prev.history[prev.history.length - 1];
    setNav({
      currentView: targetView,
      history: prev.history.slice(0, -1),
      direction: -1,
      instant: false,
      seq: prev.seq + 1
    });
  }, []);

  const commitSwipeBack = useCallback(() => {
    const prev = navRef.current;
    if (prev.history.length === 0) {
      dragX.set(0);
      setIsSwipeActive(false);
      return;
    }

    const targetView = prev.history[prev.history.length - 1];
    setNav({
      currentView: targetView,
      history: prev.history.slice(0, -1),
      direction: -1,
      instant: true,
      seq: prev.seq + 1
    });
  }, [dragX]);

  const goHome = useCallback(() => {
    if (isAnimatingSwipeRef.current) return;
    const prev = navRef.current;
    if (prev.currentView === 'landing' && prev.history.length === 0) return;

    setNav({
      currentView: 'landing',
      history: [],
      direction: -1,
      instant: false,
      seq: prev.seq + 1
    });
  }, []);

  const handleBackButtonClick = useCallback(() => {
    if (isAnimatingSwipeRef.current) return;
    const prev = navRef.current;
    if (prev.history.length === 0) return;
    if (prev.currentView === 'quiz') {
      setQuizLeaveAction('back');
      return;
    }
    goBack();
  }, [goBack]);

  const handleHomeButtonClick = useCallback(() => {
    if (isAnimatingSwipeRef.current) return;
    const prev = navRef.current;
    if (prev.currentView === 'landing' && prev.history.length === 0) return;
    if (prev.currentView === 'quiz') {
      setQuizLeaveAction('home');
      return;
    }
    goHome();
  }, [goHome]);

  const confirmLeaveQuiz = useCallback(() => {
    const action = quizLeaveAction;
    setQuizLeaveAction(null);
    if (action === 'home') {
      goHome();
    } else if (action === 'back') {
      goBack();
    }
  }, [quizLeaveAction, goHome, goBack]);

  // Import View
  const processImportData = (jsonString: string) => {
    try {
      const cleaned = stripBomAndTrim(jsonString);
      const json: unknown = JSON.parse(cleaned);
      const normalized = normalizeImportedDeck(json);
      if (normalized) {
        const decks = getDecks();
        decks.push(normalized);
        saveDecks(decks);
        showAlert('匯入成功！');
        const prevStack = navRef.current.history;
        if (prevStack[prevStack.length - 1] === 'history') {
          goBack();
        } else {
          navigateTo('history', { replace: true });
        }
      } else {
        showAlert('JSON 格式錯誤，必須包含 title 與 cards 陣列（每張卡須含 front 與 back）。');
      }
    } catch {
      showAlert('解析 JSON 錯誤！請確認格式是否正確。');
    }
  };

  const handleImportFile = (file: File) => {
    const reader = new FileReader();
    reader.onload = (event) => {
      processImportData(event.target?.result as string);
    };
    reader.readAsText(file);
  };

  const handleImport = (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    handleImportFile(file);
    e.target.value = '';
  };

  const copyExample = () => {
    const example = {
      title: "Unit 20 必備單字與衍生詞組集",
      cards: [
        {
          "front": "admire",
          "back": "欣賞；讚賞；佩服 (v.)",
          "tag": [
            { "color": "#3b82f6", "name": "動詞" },
            { "color": "#ef4444", "name": "高頻" }
          ]
        },
        {
          "front": "budget airline",
          "back": "廉價航空",
          "tag": [
            { "color": "#f59e0b" },
            { "name": "旅遊" }
          ]
        },
        {
          "front": "automobile",
          "back": "汽車 (n.)",
          "note": "The automobile industry has seen significant growth in the past decade.（汽車工業在過去十年中有了顯著的成長）"
        }
      ]
    };
    copyTextToClipboard(JSON.stringify(example, null, 2), '範例已複製到剪貼簿！', showAlert);
  };

  const startQuiz = (deck: Deck) => {
    setIsPendingModalOpen(false);
    setActiveDeck(deck);
    setQuizState({ currentIndex: 0, answers: {} });
    navigateTo('quiz');
  };

  const resumePendingQuiz = useCallback(() => {
    if (!pendingQuiz) return;
    setIsPendingModalOpen(false);
    setActiveDeck(pendingQuiz.deck);
    setQuizState(pendingQuiz.state);
    navigateTo('quiz');
  }, [pendingQuiz, navigateTo]);

  const discardPendingQuiz = useCallback(() => {
    localStorage.removeItem(DB_KEY_INCOMPLETE);
    setPendingQuiz(null);
    setIsPendingModalOpen(false);
  }, []);

  const finishQuiz = (finalAnswers: { [index: number]: boolean }) => {
    if (!activeDeck) return;
    const record: TestRecord = {
      id: generateId(),
      sourceDeckTitle: activeDeck.title,
      timestamp: getTimestamp(),
      originalCards: activeDeck.cards,
      results: finalAnswers,
      rootTitle: activeDeck.rootTitle || activeDeck.title,
      rootCards: activeDeck.rootCards || activeDeck.cards,
    };
    const history = getHistory();
    history.push(record);
    saveHistory(history);
    localStorage.removeItem(DB_KEY_INCOMPLETE);
    setPendingQuiz(null);
    setActiveTestRecord(record);
    navigateTo('result', { replace: true });
  };

  const handleGlobalBackup = () => {
    const data = {
      decks: getDecks(),
      history: getHistory(),
      folders: getFolders(),
      libraryPrefs: getLibraryPrefs()
    };
    copyTextToClipboard(
      JSON.stringify(data, null, 2),
      '全部資料已複製到剪貼簿！可以儲存成檔案備份。',
      showAlert
    );
  };

  const handleGlobalRestore = () => {
    showPrompt('請貼上備份的 JSON 資料：', (input) => {
      try {
        const data = JSON.parse(stripBomAndTrim(input));
        if (data && typeof data === 'object' && Array.isArray(data.decks) && Array.isArray(data.history)) {
          const { decks: normalizedDecks } = ensureDeckIds(data.decks);
          saveDecks(normalizedDecks as Deck[]);
          saveHistory(data.history);
          if (Array.isArray(data.folders)) {
            saveFolders(sanitizeFolders(data.folders));
          }
          if (data.libraryPrefs && typeof data.libraryPrefs === 'object') {
            saveLibraryPrefs(sanitizeLibraryPrefs(data.libraryPrefs));
          }
          showAlert('還原成功！');
          setHistoryKey((prev: number) => prev + 1);
          navigateTo('history'); // refresh
        } else showAlert('格式不正確！');
      } catch {
        showAlert('解析錯誤！');
      }
    });
  };

  const handleClearHistory = () => {
    showPrompt('請輸入「確認刪除歷史紀錄」以清空歷史紀錄', (input) => {
      if (input.trim() === '確認刪除歷史紀錄') {
        saveHistory([]);
        setHistoryKey((prev: number) => prev + 1);
        showAlert('歷史紀錄已清空');
      } else {
        showAlert('輸入錯誤，未清空紀錄');
      }
    }, { submitText: '確認刪除歷史紀錄', inputType: 'text', isDanger: true });
  };

  const handleClearDecks = () => {
    showPrompt('請輸入「確認刪除匯入的排組」以清空所有牌組', (input) => {
      if (input.trim() === '確認刪除匯入的排組') {
        saveDecks([]);
        const prefs = getLibraryPrefs();
        saveLibraryPrefs({
          ...prefs,
          mixedRootOrder: prefs.mixedRootOrder.filter((key) => !key.startsWith('deck:'))
        });
        setHistoryKey((prev: number) => prev + 1);
        showAlert('匯入的排組已清空');
      } else {
        showAlert('輸入錯誤，未清空排組');
      }
    }, { submitText: '確認刪除匯入的排組', inputType: 'text', isDanger: true });
  };

  // Global swipe-back gesture (interactive-first priority + overlay/quiz guards + anti-mis-touch axis lock)
  useEffect(() => {
    const el = viewportRef.current;
    if (!el) return;

    const handleTouchStart = (e: TouchEvent) => {
      if (
        navRef.current.history.length === 0 ||
        navRef.current.currentView === 'quiz' ||
        isLibraryEditingRef.current ||
        isLibraryOverlayOpenRef.current ||
        isGlobalModalOpenRef.current ||
        isAnimatingSwipeRef.current
      ) {
        return;
      }
      if (e.touches.length !== 1) return;
      if (shouldIgnoreSwipeStart(e.target, el)) return;

      const touch = e.touches[0];
      const rect = el.getBoundingClientRect();

      viewportWidthRef.current = rect.width || 1;
      swipeGestureRef.current = {
        active: true,
        locked: null,
        startX: touch.clientX,
        startY: touch.clientY,
        lastX: touch.clientX,
        lastTime: performance.now(),
        velocityX: 0,
        width: rect.width || 1
      };
    };

    const handleTouchMove = (e: TouchEvent) => {
      const gesture = swipeGestureRef.current;
      if (!gesture.active) return;

      if (e.touches.length !== 1) {
        if (gesture.locked === null) {
          gesture.active = false;
          gesture.locked = 'v';
        }
        return;
      }

      const touch = e.touches[0];
      const deltaX = touch.clientX - gesture.startX;
      const deltaY = touch.clientY - gesture.startY;

      if (gesture.locked === null) {
        if (!e.cancelable) {
          gesture.active = false;
          gesture.locked = 'v';
          return;
        }
        if (Math.hypot(deltaX, deltaY) < AXIS_LOCK_PX) return;
        if (deltaX > 0 && deltaX > Math.abs(deltaY) * SWIPE_DIRECTION_RATIO) {
          gesture.locked = 'h';
          setIsSwipeActive(true);
        } else {
          gesture.locked = 'v';
          gesture.active = false;
          return;
        }
      }

      if (e.cancelable) {
        e.preventDefault();
      }
      const now = performance.now();
      const dt = now - gesture.lastTime;
      if (dt > 0) {
        const instantVelocity = (touch.clientX - gesture.lastX) / dt;
        gesture.velocityX = instantVelocity * 0.6 + gesture.velocityX * 0.4;
        gesture.lastX = touch.clientX;
        gesture.lastTime = now;
      }

      const clampedX = Math.max(0, Math.min(deltaX, gesture.width));
      dragX.set(clampedX);
    };

    const handleTouchEnd = (e: TouchEvent) => {
      const gesture = swipeGestureRef.current;
      if (!gesture.active) return;
      gesture.active = false;

      if (gesture.locked !== 'h') return;

      const offset = dragX.get();
      const shouldCommit =
        e.type !== 'touchcancel' &&
        (offset > gesture.width * SWIPE_DISTANCE_RATIO ||
          (gesture.velocityX > SWIPE_VELOCITY_PX_PER_MS && offset > 24));

      isAnimatingSwipeRef.current = true;
      if (shouldCommit) {
        const remaining = Math.max(0, 1 - offset / gesture.width);
        const duration = Math.max(0.14, Math.min(0.28, remaining * 0.28));
        animate(dragX, gesture.width, {
          duration,
          ease: VIEW_EASE,
          onComplete: () => {
            isAnimatingSwipeRef.current = false;
            commitSwipeBack();
          }
        });
      } else {
        animate(dragX, 0, {
          duration: 0.22,
          ease: VIEW_EASE,
          onComplete: () => {
            isAnimatingSwipeRef.current = false;
            setIsSwipeActive(false);
          }
        });
      }
    };

    el.addEventListener('touchstart', handleTouchStart, { passive: true });
    el.addEventListener('touchmove', handleTouchMove, { passive: false });
    el.addEventListener('touchend', handleTouchEnd, { passive: true });
    el.addEventListener('touchcancel', handleTouchEnd, { passive: true });

    return () => {
      el.removeEventListener('touchstart', handleTouchStart);
      el.removeEventListener('touchmove', handleTouchMove);
      el.removeEventListener('touchend', handleTouchEnd);
      el.removeEventListener('touchcancel', handleTouchEnd);
    };
  }, [dragX, commitSwipeBack]);

  const renderView = (view: View, options?: { isPreview?: boolean }) => {
    const isPreview = options?.isPreview ?? false;
    if (view === 'landing') {
      return (
        <LandingView
          onSelectWordCards={() => navigateTo('history')}
          pendingQuiz={pendingQuiz}
          onOpenPendingModal={() => setIsPendingModalOpen(true)}
        />
      );
    }
    if (view === 'import') {
      return (
        <ImportView
          onImport={handleImport}
          onCopyExample={copyExample}
          onProcessData={processImportData}
          onHandleFile={handleImportFile}
          onShowAlert={showAlert}
        />
      );
    }
    if (view === 'quiz' && activeDeck) {
      return (
        <QuizView
          deck={activeDeck}
          state={quizState}
          setState={setQuizState}
          onFinish={finishQuiz}
          onShowAlert={showAlert}
          onUpdateDeck={setActiveDeck}
        />
      );
    }
    if (view === 'result' && activeTestRecord) {
      return (
        <ResultView
          record={activeTestRecord}
          isPreview={isPreview}
          onRetest={(cards, title, isRoot) => {
            if (isRoot) {
              startQuiz({ title, cards });
            } else {
              const resolvedRoot = resolveRootDeck(activeTestRecord, getDecks());
              startQuiz({
                title,
                cards,
                rootTitle: resolvedRoot.rootTitle,
                rootCards: resolvedRoot.rootCards
              });
            }
          }}
          onShowAlert={showAlert}
        />
      );
    }
    if (view === 'history') {
      return (
        <HistoryView
          key={isPreview ? `preview-${historyKey}` : historyKey}
          pendingQuiz={pendingQuiz}
          onResumePending={resumePendingQuiz}
          onDiscardPending={discardPendingQuiz}
          onGoImport={() => navigateTo('import')}
          onStartQuiz={startQuiz}
          onGlobalBackup={handleGlobalBackup}
          onGlobalRestore={handleGlobalRestore}
          onClearHistory={handleClearHistory}
          onClearDecks={handleClearDecks}
          onShowAlert={showAlert}
          onShowPrompt={showPrompt}
          isPreview={isPreview}
          onEditModeChange={(editing: boolean) => {
            isLibraryEditingRef.current = editing;
          }}
          onOverlayOpenChange={(isOpen: boolean) => {
            isLibraryOverlayOpenRef.current = isOpen;
          }}
          onViewRecord={(record: any) => {
            setActiveTestRecord(record);
            navigateTo('result');
          }}
        />
      );
    }
    return null;
  };

  const transitionMeta: TransitionMeta = {
    direction: nav.direction,
    instant: nav.instant
  };

  return (
    <MotionConfig reducedMotion="user">
    <div className="max-w-md mx-auto h-full flex flex-col bg-white shadow-xl relative overflow-hidden">
      <div className="flex items-center justify-between px-4 py-2 bg-gray-50 border-b border-gray-100/80 z-30 min-h-[44px]">
        <button
          onClick={handleBackButtonClick}
          disabled={!canGoBack}
          className="flex items-center gap-1 text-sm font-medium text-gray-600 px-2 py-1 rounded-lg hover:bg-gray-100 transition-opacity duration-200 disabled:opacity-40 disabled:pointer-events-none"
        >
          <ChevronLeft size={18} /> 返回
        </button>
        <button
          onClick={handleHomeButtonClick}
          aria-label="返回首頁"
          className="p-2 text-gray-600 hover:bg-gray-100 rounded-full transition-colors"
        >
          <HomeIcon size={20} />
        </button>
      </div>

      <div
        ref={viewportRef}
        className="flex-1 relative overflow-hidden bg-gray-50"
        style={{ touchAction: 'pan-y' }}
      >
        {/* Live previous-view underlay shown only during edge swipe-back */}
        {isSwipeActive && previousView && (
          <motion.div
            key={`underlay-${previousView}`}
            aria-hidden="true"
            className="absolute inset-0 bg-gray-50 pointer-events-none select-none z-10 overflow-hidden"
            style={{ x: underlayX, willChange: 'transform' }}
          >
            <div className="h-full overflow-y-auto overflow-x-hidden p-4">
              {renderView(previousView, { isPreview: true })}
            </div>
            <motion.div
              className="absolute inset-0 bg-slate-900 pointer-events-none"
              style={{ opacity: underlayScrimOpacity }}
            />
          </motion.div>
        )}

        {/* Active page stack wrapper translated smoothly by swipe gesture */}
        <motion.div
          className="absolute inset-0 z-20"
          style={{
            x: dragX,
            willChange: isSwipeActive ? 'transform' : 'auto'
          }}
        >
          {isSwipeActive && (
            <motion.div
              aria-hidden="true"
              className="absolute inset-y-0 left-0 w-6 -translate-x-full pointer-events-none"
              style={{
                opacity: edgeShadowOpacity,
                background: 'linear-gradient(to left, rgba(15, 23, 42, 0.14), rgba(15, 23, 42, 0.04) 45%, transparent)'
              }}
            />
          )}
          <AnimatePresence initial={false} custom={transitionMeta}>
            <motion.div
              key={currentView}
              custom={transitionMeta}
              variants={viewTransitionVariants}
              initial="enter"
              animate="center"
              exit="exit"
              style={{ willChange: 'transform' }}
              className={`absolute inset-0 bg-gray-50 overflow-hidden ${
                !isSwipeActive && !nav.instant ? 'view-edge-shadow' : ''
              }`}
            >
              <div className="h-full overflow-y-auto overflow-x-hidden p-4">
                {renderView(currentView)}
              </div>
              <motion.div
                aria-hidden="true"
                className="absolute inset-0 bg-slate-900 pointer-events-none"
                variants={scrimVariants}
                initial="enter"
                animate="center"
                exit="exit"
                custom={transitionMeta}
              />
            </motion.div>
          </AnimatePresence>
        </motion.div>
      </div>


      {/* Pending Quiz 3-Option Modal */}
      {typeof document !== 'undefined' && createPortal(
        <AnimatePresence>
          {isPendingModalOpen && pendingQuiz && (
            <motion.div
              initial={{ opacity: 0 }}
              animate={{ opacity: 1 }}
              exit={{ opacity: 0 }}
              transition={{ duration: 0.18 }}
              onClick={() => setIsPendingModalOpen(false)}
              className="fixed inset-0 z-[60] bg-black/40 flex items-center justify-center p-4 backdrop-blur-sm"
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
                  <h2 className="text-lg font-bold text-gray-800 mb-1">你有未完成的測驗</h2>
                  <p className="text-sm text-gray-500 mb-5 truncate">
                    {pendingQuiz.deck.title}（{Math.min(pendingQuiz.state.currentIndex + 1, pendingQuiz.deck.cards.length)}/{pendingQuiz.deck.cards.length}）
                  </p>
                  <div className="flex flex-col gap-2.5">
                    <button
                      type="button"
                      onClick={resumePendingQuiz}
                      className="w-full py-2.5 px-4 bg-blue-600 hover:bg-blue-700 text-white font-bold rounded-xl shadow transition flex items-center justify-center gap-2"
                    >
                      <Play size={16} /> 繼續測驗
                    </button>
                    <button
                      type="button"
                      onClick={() => {
                        setIsPendingModalOpen(false);
                        navigateTo('history');
                      }}
                      className="w-full py-2.5 px-4 bg-orange-100 hover:bg-orange-200 text-orange-800 font-bold rounded-xl transition flex items-center justify-center gap-2"
                    >
                      <BookOpen size={16} /> 前往單字卡
                    </button>
                    <button
                      type="button"
                      onClick={() => setIsPendingModalOpen(false)}
                      className="w-full py-2.5 px-4 bg-gray-100 hover:bg-gray-200 text-gray-600 font-medium rounded-xl transition"
                    >
                      取消
                    </button>
                  </div>
                </div>
              </motion.div>
            </motion.div>
          )}
        </AnimatePresence>,
        document.body
      )}

      {/* Quiz Leave Confirmation Modal */}
      {typeof document !== 'undefined' && createPortal(
        <AnimatePresence>
          {quizLeaveAction && (
            <motion.div
              initial={{ opacity: 0 }}
              animate={{ opacity: 1 }}
              exit={{ opacity: 0 }}
              transition={{ duration: 0.18 }}
              onClick={() => setQuizLeaveAction(null)}
              className="fixed inset-0 z-[60] bg-black/40 flex items-center justify-center p-4 backdrop-blur-sm"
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
                  <h2 className="text-lg font-bold text-gray-800 mb-2">要暫離目前測驗嗎？</h2>
                  <p className="text-sm text-gray-500 mb-5">目前的作答進度會自動保留，之後可以隨時回來繼續。</p>
                  <div className="flex gap-3 justify-end">
                    <button
                      type="button"
                      onClick={() => setQuizLeaveAction(null)}
                      className="px-4 py-2 font-medium text-gray-600 hover:bg-gray-100 rounded-lg transition"
                    >
                      繼續測驗
                    </button>
                    <button
                      type="button"
                      onClick={confirmLeaveQuiz}
                      className="px-4 py-2 font-bold text-white bg-blue-600 hover:bg-blue-700 rounded-lg shadow transition"
                    >
                      暫時離開
                    </button>
                  </div>
                </div>
              </motion.div>
            </motion.div>
          )}
        </AnimatePresence>,
        document.body
      )}

      {/* Custom Toast */}
      {typeof document !== 'undefined' && createPortal(
        <AnimatePresence>
          {toastMessage && (
            <motion.div 
              initial={{ opacity: 0, y: -20, x: '-50%' }} 
              animate={{ opacity: 1, y: 0, x: '-50%' }} 
              exit={{ opacity: 0, y: -20, x: '-50%' }}
              className="fixed top-14 left-1/2 z-[80] bg-white border border-gray-100 shadow-xl rounded-xl py-3 px-5 flex items-center justify-center pointer-events-none min-w-[250px] max-w-[calc(100vw-2rem)]"
            >
              <span className="text-gray-800 font-medium text-sm text-center">{toastMessage}</span>
            </motion.div>
          )}
        </AnimatePresence>,
        document.body
      )}

      {/* Custom Prompt Modal */}
      {typeof document !== 'undefined' && promptConfig?.isOpen && createPortal(
        <div className="fixed inset-0 z-[70] bg-black/40 flex items-center justify-center p-4 backdrop-blur-sm">
          <motion.div 
            initial={{ scale: 0.95, opacity: 0 }}
            animate={{ scale: 1, opacity: 1 }}
            className="bg-white rounded-2xl shadow-2xl w-full max-w-sm overflow-hidden"
          >
            <div className="p-5">
              <h2 className="text-lg font-bold text-gray-800 mb-4">{promptConfig.title}</h2>
              <form onSubmit={(e) => {
                e.preventDefault();
                // close prompt first
                setPromptConfig(null);
                // if requireInput explicitly set to false, it's a confirmation-only prompt
                if (promptConfig.requireInput === false) {
                  promptConfig.onSubmit('');
                  return;
                }
                const formData = new FormData(e.currentTarget);
                const inputVal = formData.get('promptInput') as string;
                if (inputVal && inputVal.trim() !== '') {
                  promptConfig.onSubmit(inputVal);
                }
              }}>
                {promptConfig.requireInput === false ? null : (
                  promptConfig.inputType === 'text' ? (
                    <input 
                      type="text"
                      name="promptInput"
                      defaultValue={promptConfig.defaultValue ?? ''}
                      className={`w-full p-3 border rounded-xl focus:ring-2 focus:outline-none mb-4 text-sm ${promptConfig.isDanger ? 'focus:ring-red-500 border-red-300' : 'focus:ring-blue-500'}`}
                      placeholder="請在此輸入..."
                      autoFocus
                      autoComplete="off"
                    />
                  ) : (
                    <textarea 
                      name="promptInput"
                      defaultValue={promptConfig.defaultValue ?? ''}
                      className={`w-full h-32 p-3 border rounded-xl focus:ring-2 focus:outline-none mb-4 resize-none text-sm ${promptConfig.isDanger ? 'focus:ring-red-500 border-red-300' : 'focus:ring-blue-500'}`}
                      placeholder="請在此輸入..."
                      autoFocus
                    />
                  )
                )}
                <div className="flex gap-3 justify-end">
                  <button type="button" onClick={() => setPromptConfig(null)} className="px-4 py-2 font-medium text-gray-500 hover:bg-gray-100 rounded-lg transition">取消</button>
                  <button type="submit" className={`px-4 py-2 font-bold text-white rounded-lg shadow transition ${promptConfig.isDanger ? 'bg-red-600 hover:bg-red-700' : 'bg-blue-600 hover:bg-blue-700'}`}>{promptConfig.submitText || '確認'}</button>
                </div>
              </form>
            </div>
          </motion.div>
        </div>,
        document.body
      )}
    </div>
    </MotionConfig>
  );
}

// --- Shared Tag Components ---

function TagPill({
  tag,
  size = 'md',
  surface = 'front'
}: {
  tag: Tag;
  size?: 'sm' | 'md';
  surface?: 'front' | 'back' | 'list';
}) {
  const hasColor = Boolean(tag.color);
  const hasName = Boolean(tag.name);
  if (!hasColor && !hasName) return null;

  const surfaceClass =
    surface === 'back'
      ? 'bg-white/90 border-indigo-200/80 text-indigo-800'
      : 'bg-slate-100/95 border-slate-200/80 text-slate-700';

  const dotSizeClass = size === 'sm' ? 'w-2 h-2' : 'w-2.5 h-2.5';

  if (hasColor && !hasName) {
    const circleSizeClass = size === 'sm' ? 'w-[18px] h-[18px]' : 'w-6 h-6';
    return (
      <span
        title={tag.color}
        aria-label={`標籤色碼 ${tag.color}`}
        className={`shrink-0 inline-flex items-center justify-center rounded-full border ${circleSizeClass} ${surfaceClass}`}
      >
        <span
          className={`rounded-full ring-1 ring-black/10 ${dotSizeClass}`}
          style={{ backgroundColor: tag.color }}
        />
      </span>
    );
  }

  const pillSizeClass =
    size === 'sm'
      ? 'px-2 py-0.5 text-[11px] leading-tight gap-1'
      : 'px-2.5 py-1 text-xs leading-tight gap-1.5';

  return (
    <span
      className={`shrink-0 inline-flex items-center rounded-full border font-medium whitespace-nowrap ${pillSizeClass} ${surfaceClass}`}
    >
      {hasColor && (
        <span
          className={`shrink-0 rounded-full ring-1 ring-black/10 ${dotSizeClass}`}
          style={{ backgroundColor: tag.color }}
        />
      )}
      <span>{tag.name}</span>
    </span>
  );
}

function TagScrollStrip({
  tags,
  size = 'md',
  surface = 'front',
  align = 'left',
  isolateGesture = false,
  interactive = true
}: {
  tags: Tag[];
  size?: 'sm' | 'md';
  surface?: 'front' | 'back' | 'list';
  align?: 'left' | 'right';
  isolateGesture?: boolean;
  interactive?: boolean;
}) {
  const scrollRef = useRef<HTMLDivElement | null>(null);
  const trackRef = useRef<HTMLDivElement | null>(null);
  const [scrollMeta, setScrollMeta] = useState({
    isOverflowing: false,
    canScrollLeft: false,
    canScrollRight: false
  });

  const validTags = sanitizeTags(tags);

  const measure = useCallback(() => {
    const el = scrollRef.current;
    if (!el) return;
    const overflows = el.scrollWidth > el.clientWidth + 1;
    const canScrollLeft = overflows && el.scrollLeft > 1;
    const canScrollRight = overflows && el.scrollLeft + el.clientWidth < el.scrollWidth - 1;
    setScrollMeta((prev) =>
      prev.isOverflowing === overflows &&
      prev.canScrollLeft === canScrollLeft &&
      prev.canScrollRight === canScrollRight
        ? prev
        : { isOverflowing: overflows, canScrollLeft, canScrollRight }
    );
  }, []);

  useLayoutEffect(() => {
    measure();
  }, [measure, tags]);

  useEffect(() => {
    const el = scrollRef.current;
    const track = trackRef.current;
    if (!el) return;

    const handleWheel = (e: WheelEvent) => {
      if (el.scrollWidth <= el.clientWidth + 1) return;
      if (Math.abs(e.deltaY) > Math.abs(e.deltaX)) {
        el.scrollLeft += e.deltaY;
        e.preventDefault();
        e.stopPropagation();
        measure();
      } else if (Math.abs(e.deltaX) > 0) {
        e.stopPropagation();
      }
    };

    el.addEventListener('wheel', handleWheel, { passive: false });

    const observer =
      typeof ResizeObserver !== 'undefined' ? new ResizeObserver(() => measure()) : null;
    observer?.observe(el);
    if (track) observer?.observe(track);

    return () => {
      el.removeEventListener('wheel', handleWheel);
      observer?.disconnect();
    };
  }, [measure]);

  if (!validTags || validTags.length === 0) return null;

  const { isOverflowing, canScrollLeft, canScrollRight } = scrollMeta;
  const fadeFromClass = surface === 'back' ? 'from-indigo-50' : 'from-white';
  const stopIfOverflowing = (e: React.SyntheticEvent) => {
    if (isolateGesture && isOverflowing) {
      e.stopPropagation();
    }
  };

  return (
    <div
      className={`relative max-w-full ${align === 'right' ? 'w-fit ml-auto' : 'w-full'} ${
        !interactive ? 'pointer-events-none' : ''
      }`}
    >
      <div
        ref={scrollRef}
        onScroll={measure}
        onPointerDown={stopIfOverflowing}
        onTouchStart={stopIfOverflowing}
        onClick={stopIfOverflowing}
        style={{
          touchAction: isOverflowing ? 'pan-x' : undefined,
          overscrollBehaviorX: isOverflowing ? 'contain' : undefined
        }}
        className={`w-full ${isOverflowing ? 'overflow-x-auto no-scrollbar' : 'overflow-hidden'}`}
      >
        <div
          ref={trackRef}
          className={`flex items-center flex-nowrap w-max ${size === 'sm' ? 'gap-1' : 'gap-1.5'}`}
        >
          {validTags.map((tag, index) => (
            <TagPill key={index} tag={tag} size={size} surface={surface} />
          ))}
        </div>
      </div>

      {isOverflowing && canScrollLeft && (
        <div
          aria-hidden="true"
          className={`pointer-events-none absolute inset-y-0 left-0 w-4 bg-gradient-to-r ${fadeFromClass} to-transparent`}
        />
      )}
      {isOverflowing && canScrollRight && (
        <div
          aria-hidden="true"
          className={`pointer-events-none absolute inset-y-0 right-0 w-4 bg-gradient-to-l ${fadeFromClass} to-transparent`}
        />
      )}
    </div>
  );
}

// --- Views ---

function LandingView({
  onSelectWordCards,
  pendingQuiz,
  onOpenPendingModal
}: {
  onSelectWordCards: () => void;
  pendingQuiz: IncompleteQuiz | null;
  onOpenPendingModal: () => void;
}) {
  const pendingCurrent = pendingQuiz
    ? Math.min(pendingQuiz.state.currentIndex + 1, pendingQuiz.deck.cards.length)
    : 0;
  const pendingTotal = pendingQuiz ? pendingQuiz.deck.cards.length : 0;

  return (
    <div className="flex flex-col items-center justify-center h-full gap-4 px-4 text-center">
      <div className="bg-blue-100 p-4 rounded-full text-blue-600 mb-2">
        <Layers size={36} />
      </div>
      <div>
        <h2 className="text-2xl font-bold mb-1">閃卡測驗平台</h2>
        <p className="text-gray-500 text-sm">選擇下面的其中一個測驗方式</p>
      </div>

      <div className="mt-2 w-full max-w-sm bg-orange-100 text-orange-800 rounded-full px-4 py-3 flex items-center gap-3 shadow-sm hover:bg-orange-200/80 transition">
        <button
          type="button"
          onClick={onSelectWordCards}
          className="flex-1 min-w-0 flex items-center gap-3 text-left rounded-full focus:outline-none focus-visible:ring-2 focus-visible:ring-orange-400"
        >
          <div className="w-11 h-11 shrink-0 rounded-full bg-white text-orange-600 flex items-center justify-center shadow-sm">
            <BookOpen size={20} />
          </div>
          <span className="font-bold truncate">單字卡</span>
        </button>

        {pendingQuiz && (
          <button
            type="button"
            onClick={(e) => {
              e.stopPropagation();
              onOpenPendingModal();
            }}
            className="shrink-0 ml-auto bg-orange-500 hover:bg-orange-600 text-white text-xs font-bold px-3 py-1.5 rounded-full shadow-sm transition active:scale-95 whitespace-nowrap focus:outline-none focus-visible:ring-2 focus-visible:ring-orange-400"
          >
            待完成 {pendingCurrent}/{pendingTotal}
          </button>
        )}
      </div>
    </div>
  );
}

function ImportView({ 
  onImport, 
  onCopyExample, 
  onProcessData, 
  onHandleFile,
  onShowAlert
}: { 
  onImport: any; 
  onCopyExample: any; 
  onProcessData: (data: string) => void;
  onHandleFile: (file: File) => void;
  onShowAlert: (msg: string) => void;
}) {
  const [textInput, setTextInput] = useState("");
  const [isDragging, setIsDragging] = useState(false);

  const handleDragOver = (e: React.DragEvent) => {
    e.preventDefault();
    setIsDragging(true);
  };

  const handleDragLeave = (e: React.DragEvent) => {
    e.preventDefault();
    setIsDragging(false);
  };

  const handleDrop = (e: React.DragEvent) => {
    e.preventDefault();
    setIsDragging(false);
    const file = e.dataTransfer.files?.[0];
    if (file) {
      if (file.name.endsWith('.json') || file.name.endsWith('.txt')) {
        onHandleFile(file);
      } else {
        onShowAlert('請上傳 .json 或 .txt 格式的檔案');
      }
    }
  };

  return (
    <div 
      className={`flex flex-col items-center justify-center h-full gap-4 px-4 text-center transition-colors duration-200 ${isDragging ? 'bg-blue-50 border-2 border-dashed border-blue-400 rounded-xl' : ''}`}
      onDragOver={handleDragOver}
      onDragLeave={handleDragLeave}
      onDrop={handleDrop}
    >
      <div className="bg-blue-100 p-4 rounded-full text-blue-600 mb-2">
        <Upload size={36} />
      </div>
      <div>
        <h2 className="text-2xl font-bold mb-1">匯入您的單字卡</h2>
        <p className="text-gray-500 text-sm">支援 .json / .txt 檔案拖放、點擊上傳，或直接貼上 JSON 內容</p>
      </div>
      
      <div className="w-full max-w-sm flex flex-col gap-3">
        <textarea
          className="w-full h-32 p-3 border rounded-xl resize-none focus:outline-none focus:ring-2 focus:ring-blue-500 text-sm"
          placeholder="在此貼上或輸入 JSON 文字..."
          value={textInput}
          onChange={(e) => setTextInput(e.target.value)}
        />
        <button 
          onClick={() => {
            if (!textInput.trim()) return onShowAlert("請先輸入內容");
            onProcessData(textInput);
          }}
          className="bg-blue-100 text-blue-700 px-4 py-2 rounded-xl font-medium hover:bg-blue-200 transition shadow-sm w-full"
        >
          提交文字內容
        </button>
      </div>

      <div className="mt-2 text-gray-400 text-sm">或</div>

      <label className="bg-blue-600 text-white px-8 py-3 rounded-xl font-medium cursor-pointer hover:bg-blue-700 transition shadow-lg w-full max-w-sm">
        點擊選擇檔案上傳
        <input type="file" accept=".json,.txt" className="hidden" onChange={onImport} />
      </label>

      <button onClick={onCopyExample} className="text-blue-600 flex items-center justify-center gap-2 mt-2 hover:underline text-sm">
        <Copy size={16} /> 複製參考格式
      </button>
    </div>
  );
}

function QuizView({
  deck,
  state,
  setState,
  onFinish,
  onShowAlert,
  onUpdateDeck
}: {
  deck: Deck;
  state: any;
  setState: any;
  onFinish: (ans: any) => void;
  onShowAlert: (msg: string) => void;
  onUpdateDeck: (deck: Deck) => void;
}) {
  const [isFlipped, setIsFlipped] = useState(false);
  const [cardMotion, setCardMotion] = useState<{ enterX: number; exitX: number }>({ enterX: 0, exitX: 0 });
  const [isMenuOpen, setIsMenuOpen] = useState(false);
  const menuRef = React.useRef<HTMLDivElement | null>(null);
  const card = deck.cards[state.currentIndex];
  const isFinished = state.currentIndex >= deck.cards.length;

  useEffect(() => {
    if (!isMenuOpen) return;
    const handleClick = (event: MouseEvent) => {
      if (!menuRef.current) return;
      if (menuRef.current.contains(event.target as Node)) return;
      setIsMenuOpen(false);
    };
    document.addEventListener('mousedown', handleClick);
    return () => document.removeEventListener('mousedown', handleClick);
  }, [isMenuOpen]);

  const handleAnswer = (know: boolean) => {
    setCardMotion({ enterX: 0, exitX: know ? 300 : -300 });
    setIsFlipped(false);
    setIsMenuOpen(false);
    const newAnswers = { ...state.answers, [state.currentIndex]: know };
    setState({ currentIndex: state.currentIndex + 1, answers: newAnswers });
    if (state.currentIndex + 1 >= deck.cards.length) finish(newAnswers);
  };

  const finish = (finalAnswers: any) => {
    onFinish(finalAnswers);
  };

  const prevCard = () => {
    if (state.currentIndex > 0) {
      setCardMotion({ enterX: -160, exitX: 280 });
      setIsFlipped(false);
      setIsMenuOpen(false);
      setState({ ...state, currentIndex: state.currentIndex - 1 });
    }
  };
  const nextCard = () => {
    if (state.currentIndex < deck.cards.length - 1) {
      setCardMotion({ enterX: 160, exitX: -280 });
      setIsFlipped(false);
      setIsMenuOpen(false);
      setState({ ...state, currentIndex: state.currentIndex + 1 });
    }
  };

  const shuffleRemaining = () => {
    const answeredEntries: { card: Card; answer: boolean }[] = [];
    const unansweredCards: Card[] = [];

    deck.cards.forEach((item, index) => {
      const answer = state.answers[index];
      if (answer === true || answer === false) {
        answeredEntries.push({ card: item, answer });
      } else {
        unansweredCards.push(item);
      }
    });

    if (unansweredCards.length === 0) {
      onShowAlert('已無未作答題目');
      setIsMenuOpen(false);
      return;
    }

    const shuffledUnanswered = shuffleArray(unansweredCards);
    const newCards = [...answeredEntries.map((entry) => entry.card), ...shuffledUnanswered];
    const newAnswers: { [index: number]: boolean } = {};
    answeredEntries.forEach((entry, idx) => {
      newAnswers[idx] = entry.answer;
    });

    onUpdateDeck({ ...deck, cards: newCards });
    setState({ currentIndex: answeredEntries.length, answers: newAnswers });
    setIsFlipped(false);
    setCardMotion({ enterX: 0, exitX: 0 });
    setIsMenuOpen(false);
  };

  if (isFinished) return null;

  const validCardTags = sanitizeTags(card.tag);

  return (
    <div className="flex flex-col h-full">
      <div className="flex justify-between items-center mb-4">
        <div className="text-sm font-medium text-gray-500">
          進度: {state.currentIndex + 1} / {deck.cards.length}
        </div>
        {state.answers[state.currentIndex] !== undefined && (
          <div className={`text-xs px-2 py-1 rounded-full text-white font-bold ${state.answers[state.currentIndex] ? 'bg-green-500' : 'bg-red-500'}`}>
            先前作答: {state.answers[state.currentIndex] ? '會' : '不會'}
          </div>
        )}
      </div>

      <div className="flex-1 relative flex items-center justify-center w-full">
        {/* Swipeable Card Area */}
        <AnimatePresence mode="popLayout" custom={cardMotion}>
          <motion.div
            key={state.currentIndex}
            custom={cardMotion}
            variants={{
              initial: (motionCfg: { enterX: number; exitX: number }) =>
                motionCfg.enterX !== 0
                  ? { x: motionCfg.enterX, opacity: 0, scale: 0.96, rotate: motionCfg.enterX < 0 ? -2 : 2 }
                  : { scale: 0.92, opacity: 0, y: 18 },
              animate: { x: 0, scale: 1, opacity: 1, y: 0, rotate: 0 },
              exit: (motionCfg: { enterX: number; exitX: number }) => ({
                x: motionCfg.exitX,
                opacity: 0,
                transition: { duration: 0.2 }
              })
            }}
            initial="initial"
            animate="animate"
            exit="exit"
            transition={{ type: 'spring', stiffness: 300, damping: 25 }}
            className="w-full h-96 relative perspective-1000"
            drag="x"
            dragConstraints={{ left: 0, right: 0 }}
            onDragEnd={(_, { offset }) => {
              const swipeLeft = offset.x < -50;
              const swipeRight = offset.x > 50;
              if (swipeRight) handleAnswer(true);
              else if (swipeLeft) handleAnswer(false);
            }}
          >
            <motion.div
              className="w-full h-full cursor-pointer preserve-3d transition-transform duration-500 ease-in-out relative"
              style={{ transform: isFlipped ? 'rotateY(180deg)' : 'rotateY(0deg)' }}
              onClick={() => {
                setIsMenuOpen(false);
                setIsFlipped(!isFlipped);
              }}
            >
              {/* Front */}
              <div
                className={`absolute w-full h-full bg-white rounded-2xl shadow-lg border-2 border-slate-100 p-6 flex items-center justify-center backface-hidden ${
                  validCardTags ? 'pb-14' : ''
                }`}
                style={{ transform: 'rotateY(0deg)' }}
              >
                <h2 className="text-3xl font-bold text-center text-slate-800 break-words">{card.front}</h2>
                <div
                  ref={menuRef}
                  className={`absolute top-4 right-4 z-20 transition-opacity duration-300 ${isFlipped ? 'opacity-0 pointer-events-none' : 'opacity-100'}`}
                  onClick={(e) => e.stopPropagation()}
                  onPointerDown={(e) => e.stopPropagation()}
                >
                  <button
                    type="button"
                    aria-label="選單"
                    aria-expanded={isMenuOpen}
                    className="p-1.5 rounded-full text-slate-500 hover:bg-slate-100"
                    onClick={() => setIsMenuOpen((open) => !open)}
                  >
                    <MoreVertical size={18} />
                  </button>
                  {isMenuOpen && (
                    <div className="absolute right-0 mt-2 w-44 bg-white border border-slate-200 rounded-lg shadow-lg text-sm overflow-hidden">
                      <button
                        type="button"
                        className="w-full text-left px-3 py-2 hover:bg-slate-50 text-slate-700"
                        onClick={(e) => {
                          e.stopPropagation();
                          shuffleRemaining();
                        }}
                      >
                        打亂未作答題目
                      </button>
                    </div>
                  )}
                </div>
                {validCardTags && (
                  <div
                    className={`absolute bottom-4 left-4 right-4 z-10 backface-hidden transition-opacity duration-200 ${
                      isFlipped ? 'opacity-0 pointer-events-none' : 'opacity-100'
                    }`}
                  >
                    <TagScrollStrip
                      tags={validCardTags}
                      size="md"
                      surface="front"
                      align="left"
                      isolateGesture
                      interactive={!isFlipped}
                    />
                  </div>
                )}
              </div>
              {/* Back */}
              <div
                className={`absolute w-full h-full bg-indigo-50 rounded-2xl shadow-lg border-2 border-indigo-100 p-6 flex flex-col items-center justify-center backface-hidden ${
                  validCardTags ? 'pb-14' : ''
                }`}
                style={{ transform: 'rotateY(180deg)' }}
              >
                <h2 className="text-3xl font-bold text-center text-indigo-900 break-words">{card.back}</h2>
                {validCardTags && (
                  <div
                    className={`absolute bottom-4 left-4 right-4 z-10 backface-hidden transition-opacity duration-200 ${
                      !isFlipped ? 'opacity-0 pointer-events-none' : 'opacity-100'
                    }`}
                  >
                    <TagScrollStrip
                      tags={validCardTags}
                      size="md"
                      surface="back"
                      align="left"
                      isolateGesture
                      interactive={isFlipped}
                    />
                  </div>
                )}
              </div>
            </motion.div>
          </motion.div>
        </AnimatePresence>
      </div>

      <div className="mt-8 flex gap-4 w-full">
        <button onClick={() => handleAnswer(false)} className="flex-1 bg-red-100 hover:bg-red-200 text-red-600 font-bold py-4 rounded-xl flex items-center justify-center gap-2 transition active:scale-95">
          <X size={24} /> 不會 (左滑)
        </button>
        <button onClick={() => handleAnswer(true)} className="flex-1 bg-green-100 hover:bg-green-200 text-green-600 font-bold py-4 rounded-xl flex items-center justify-center gap-2 transition active:scale-95">
          <Check size={24} /> 會 (右滑)
        </button>
      </div>

      <div className="flex justify-between mt-6">
        <button disabled={state.currentIndex === 0} onClick={prevCard} className="flex items-center text-gray-500 disabled:opacity-30 disabled:pointer-events-none p-2 active:bg-gray-200 rounded">
          <ChevronLeft size={20}/> 上一題
        </button>
        <button disabled={state.currentIndex >= deck.cards.length - 1} onClick={nextCard} className="flex items-center text-gray-500 disabled:opacity-30 disabled:pointer-events-none p-2 active:bg-gray-200 rounded">
          下一題 <ChevronRight size={20}/>
        </button>
      </div>
    </div>
  );
}

function ResultView({ record, onRetest, onShowAlert, isPreview = false }: { record: TestRecord, onRetest: (cards: Card[], title: string, isRoot?: boolean) => void, onShowAlert: (msg: string) => void, isPreview?: boolean }) {
  const total = record.originalCards.length;
  const correct = Object.values(record.results).filter(v => v).length;
  const incorrect = total - correct;
  const resolvedRoot = useMemo(() => resolveRootDeck(record, getDecks()), [record]);

  const data = [
    { name: '會', value: correct, color: '#22c55e' },
    { name: '不會', value: incorrect, color: '#ef4444' }
  ];
  const chartData = data.filter((slice) => slice.value > 0);
  const hasSingleSlice = chartData.length <= 1;
  const gapColor = '#f9fafb';

  const exportJSON = (title: string, cards: Card[]) => {
    const payload = buildCleanDeckExport(title, cards);
    copyTextToClipboard(JSON.stringify(payload, null, 2), '已匯出並複製到剪貼簿！', onShowAlert);
  };

  const getMistakesCards = () => record.originalCards.filter((_, i) => !record.results[i]);

  return (
    <div className="flex flex-col pb-10">
      <h2 className="text-2xl font-bold text-center mb-6 mt-2">測驗結果</h2>
      
      <div className="h-48 w-full">
        <ResponsiveContainer width="100%" height="100%">
          <PieChart>
            <Pie
              data={chartData}
              cx="50%"
              cy="50%"
              innerRadius={50}
              outerRadius={80}
              dataKey="value"
              isAnimationActive={!isPreview}
              stroke={hasSingleSlice ? 'none' : gapColor}
              strokeWidth={hasSingleSlice ? 0 : 4}
            >
              {chartData.map((entry, index) => <Cell key={`cell-${index}`} fill={entry.color} />)}
            </Pie>
            <RechartsTooltip />
          </PieChart>
        </ResponsiveContainer>
      </div>
      <div className="flex justify-center gap-8 text-sm font-medium">
        <div className="text-green-600">會: {correct} 題</div>
        <div className="text-red-600">不會: {incorrect} 題</div>
      </div>

      <div className="mt-8 flex flex-col gap-3">
        <button className="bg-blue-600 text-white font-bold py-3 px-4 rounded-xl shadow-md w-full" onClick={() => onRetest(resolvedRoot.rootCards, resolvedRoot.rootTitle, true)}>
          再考一次 (完整)
        </button>
        {incorrect > 0 && (
          <button className="bg-rose-500 text-white font-bold py-3 px-4 rounded-xl shadow-md w-full" onClick={() => onRetest(getMistakesCards(), makeMistakeTitle(record.sourceDeckTitle))}>
            考錯題 ({incorrect})
          </button>
        )}
        {resolvedRoot.rootCards.length !== record.originalCards.length && (
          <button className="bg-indigo-600 text-white font-bold py-3 px-4 rounded-xl shadow-md w-full" onClick={() => onRetest(record.originalCards, record.sourceDeckTitle)}>
            再考一次 (本次)
          </button>
        )}
      </div>

      <details className="mt-8 bg-white border rounded-xl overflow-hidden shadow-sm">
        <summary className="p-4 font-bold bg-gray-50 cursor-pointer flex items-center justify-between">
          <span>詳細測驗清單</span>
          <List size={20} className="text-gray-400" />
        </summary>
        <div className="divide-y max-h-64 overflow-y-auto">
          {record.originalCards.map((c, i) => {
            const validCardTags = sanitizeTags(c.tag);
            return (
              <div key={i} className="p-4 text-sm flex items-start gap-3">
                <div className={`mt-1.5 flex-shrink-0 w-3 h-3 rounded-full ${record.results[i] ? 'bg-green-500' : 'bg-red-500'}`} />
                <div className="flex-1 min-w-0">
                  <div className="flex items-center justify-between gap-2 min-w-0">
                    <div className="font-bold min-w-0 break-words flex-1">{c.front}</div>
                    {validCardTags && (
                      <div className="min-w-0 max-w-[55%] shrink-0">
                        <TagScrollStrip tags={validCardTags} size="sm" surface="list" align="right" />
                      </div>
                    )}
                  </div>
                  <div className="text-gray-600 mb-1 break-words">{c.back}</div>
                  {c.note && <div className="text-xs text-amber-600 bg-amber-50 p-2 rounded w-full">註解：{c.note}</div>}
                </div>
              </div>
            );
          })}
        </div>
      </details>

      <div className="mt-8 p-4 bg-gray-100 rounded-xl border">
        <div className="text-sm font-bold text-gray-700 mb-3">匯出功能</div>
        <div className="flex flex-col gap-2">
          {/* Note: since "export original" might mean the original imported entire deck, but we only have record.originalCards here. 
              We'll use originalCards for "original". In a real system we'd look up the real original deck from `DB_KEY_DECKS`. */}
          <button onClick={() => exportJSON(record.sourceDeckTitle, record.originalCards)} className="text-sm bg-white border py-2 rounded shadow-sm hover:bg-gray-50 text-left px-4">
            匯出本次牌組
          </button>
          <button onClick={() => exportJSON(record.sourceDeckTitle + ' 錯題', getMistakesCards())} className="text-sm bg-white border py-2 rounded shadow-sm hover:bg-gray-50 text-left px-4">
            匯出錯題牌組
          </button>
        </div>
      </div>
    </div>
  );
}

function HistoryView({
  pendingQuiz,
  onResumePending,
  onDiscardPending,
  onGoImport,
  onStartQuiz,
  onGlobalBackup,
  onGlobalRestore,
  onClearHistory,
  onClearDecks,
  onShowAlert,
  onShowPrompt,
  onViewRecord,
  isPreview = false,
  onEditModeChange,
  onOverlayOpenChange
}: any) {
  const [history, setHistory] = useState<TestRecord[]>([]);
  const [decks, setDecks] = useState<Deck[]>([]);

  useEffect(() => {
    setHistory(getHistory().reverse());
    const { decks: migratedDecks, changed } = ensureDeckIds(getDecks());
    if (changed) {
      saveDecks(migratedDecks as Deck[]);
    }
    setDecks(migratedDecks as Deck[]);
  }, []);

  const removeHistoryItem = (id: string) => {
    onShowPrompt('確認要刪除此筆測驗歷史？', () => {
      const newHistory = history.filter(h => h.id !== id);
      saveHistory([...newHistory].reverse());
      setHistory(newHistory);
      onShowAlert('已刪除測驗歷史');
    }, { submitText: '刪除', isDanger: true, requireInput: false });
  };

  return (
    <div className="pb-10">
      <button
        type="button"
        onClick={onGoImport}
        className="w-full mb-6 bg-blue-600 hover:bg-blue-700 text-white font-bold py-3.5 px-4 rounded-xl shadow-md transition active:scale-[0.99] flex items-center justify-center gap-2"
      >
        <Upload size={18} /> 匯入單字卡
      </button>

      <DeckLibrarySection
        decks={decks}
        setDecks={(next) => {
          saveDecks(next as Deck[]);
          setDecks(next as Deck[]);
        }}
        onStartQuiz={(dk) => onStartQuiz(dk as Deck)}
        onExportDeck={(dk) => {
          const payload = buildCleanDeckExport(dk.title, dk.cards);
          copyTextToClipboard(JSON.stringify(payload, null, 2), '已複製牌組', onShowAlert);
        }}
        onShowAlert={onShowAlert}
        onShowPrompt={onShowPrompt}
        onEditModeChange={onEditModeChange}
        onOverlayOpenChange={onOverlayOpenChange}
        isPreview={isPreview}
      />

      <h3 className="font-bold text-gray-700 mb-3 border-b pb-2">測驗歷史</h3>
      <div className="flex flex-col gap-3">
        {pendingQuiz && (() => {
          const current = Math.min(pendingQuiz.state.currentIndex + 1, pendingQuiz.deck.cards.length);
          const total = pendingQuiz.deck.cards.length;
          return (
            <div className="bg-orange-50/70 border border-orange-200 rounded-xl p-3 flex flex-col gap-2 shadow-sm text-sm">
              <div className="flex justify-between items-start gap-2">
                <div className="flex items-center gap-2 min-w-0">
                  <span className="shrink-0 text-[11px] font-bold px-2 py-0.5 rounded-full bg-orange-500 text-white">待完成</span>
                  <span className="font-bold text-gray-800 truncate">{pendingQuiz.deck.title}</span>
                </div>
                <span className="shrink-0 text-xs text-orange-700 font-medium">未完成</span>
              </div>
              <div className="flex gap-2 text-xs text-gray-600">
                <span>進度：第 {current} / {total} 題</span>
              </div>
              <div className="flex gap-2 mt-1 items-center">
                <button
                  onClick={onResumePending}
                  className="text-xs font-semibold px-3 py-1.5 bg-blue-600 hover:bg-blue-700 text-white rounded flex items-center gap-1 transition"
                >
                  <Play size={12} /> 繼續測驗
                </button>
                <button
                  onClick={() => {
                    onShowPrompt('確認要刪除此未完成的測驗進度？', () => {
                      onDiscardPending();
                      onShowAlert('已刪除未完成的測驗');
                    }, { submitText: '刪除', isDanger: true, requireInput: false });
                  }}
                  className="ml-auto text-xs font-semibold px-2.5 py-1.5 bg-red-100 hover:bg-red-200 text-red-600 rounded flex items-center gap-1 transition"
                >
                  <Trash2 size={12} /> 刪除
                </button>
              </div>
            </div>
          );
        })()}
        {history.length === 0 && !pendingQuiz && <div className="text-sm text-gray-400">尚無測驗歷史</div>}
        {history.map(record => (
          <div key={record.id} className="bg-white border rounded-xl p-3 flex flex-col gap-2 shadow-sm text-sm">
            <div className="flex justify-between items-start">
              <span className="font-bold text-gray-800">{record.sourceDeckTitle}</span>
              <span className="text-xs text-gray-400">{record.timestamp}</span>
            </div>
            <div className="flex gap-2 text-xs text-gray-600">
              <span>共 {record.originalCards.length} 題</span>
              <span className="text-green-600">會 {Object.values(record.results).filter(v=>v).length}</span>
              <span className="text-red-600">不會 {record.originalCards.length - Object.values(record.results).filter(v=>v).length}</span>
            </div>
            <div className="flex gap-2 mt-1 items-center">
              <div className="flex gap-2 items-center">
               <button onClick={() => {
                 const resolvedRoot = resolveRootDeck(record, decks);
                 onStartQuiz({
                   title: record.sourceDeckTitle,
                   cards: record.originalCards,
                   rootTitle: resolvedRoot.rootTitle,
                   rootCards: resolvedRoot.rootCards
                 });
               }} className="text-xs font-semibold px-2 py-1 bg-blue-50 text-blue-600 rounded">重考</button>
               <button onClick={() => {
                 const mistakes = record.originalCards.filter((_, i) => !record.results[i]);
                 if (mistakes.length > 0) {
                   const resolvedRoot = resolveRootDeck(record, decks);
                   onStartQuiz({
                     title: makeMistakeTitle(record.sourceDeckTitle),
                     cards: mistakes,
                     rootTitle: resolvedRoot.rootTitle,
                     rootCards: resolvedRoot.rootCards
                   });
                 } else {
                   onShowAlert('本次測驗全對，無錯題可考！');
                 }
               }} className="text-xs font-semibold px-2 py-1 bg-red-50 text-red-600 rounded">考錯題</button>
              </div>
              <div className="ml-auto flex gap-2 items-center">
               <button onClick={() => onViewRecord(record)} className="text-xs font-semibold px-2 py-1 bg-green-50 text-green-600 rounded flex items-center gap-1"><List size={12}/>詳情</button>
               <button onClick={() => {
                 const payload = buildCleanDeckExport(record.sourceDeckTitle, record.originalCards);
                 copyTextToClipboard(JSON.stringify(payload, null, 2), '已複製測驗牌組', onShowAlert);
               }} className="text-xs font-semibold px-2 py-1 bg-gray-100 text-gray-700 rounded flex items-center gap-1"><Download size={12}/>匯出</button>
               <button onClick={() => removeHistoryItem(record.id)} className="text-xs font-semibold px-2 py-1 bg-red-100 text-red-600 rounded flex items-center gap-1"><Trash2 size={12}/>刪除</button>
              </div>
            </div>
          </div>
        ))}
      </div>
      
      <div className="mt-8 border-t pt-6 flex flex-col gap-3">
        <div className="flex justify-between gap-2">
          <button onClick={onGlobalBackup} className="flex-1 bg-gray-800 hover:bg-gray-900 text-white text-sm font-bold py-3 rounded-xl shadow-sm transition flex items-center justify-center gap-1.5">
            <Download size={16} /> 一鍵備份
          </button>
          <button onClick={onGlobalRestore} className="flex-1 bg-gray-200 hover:bg-gray-300 text-gray-800 text-sm font-bold py-3 rounded-xl shadow-sm transition flex items-center justify-center gap-1.5">
            <Upload size={16} /> 一鍵還原
          </button>
        </div>
        <button onClick={onClearDecks} className="w-full bg-red-100 text-red-600 hover:bg-red-200 font-bold py-3 rounded-xl shadow-sm transition flex items-center justify-center gap-2">
          <Trash2 size={18}/>一鍵刪除匯入排組
        </button>
        <button onClick={onClearHistory} className="w-full bg-red-100 text-red-600 hover:bg-red-200 font-bold py-3 rounded-xl shadow-sm transition flex items-center justify-center gap-2">
          <Trash2 size={18}/>一鍵刪除歷史紀錄
        </button>
      </div>
    </div>
  );
}
