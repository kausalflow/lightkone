import { useEffect, useMemo, useRef, useState } from "preact/hooks";
import type { ActionResult, Attachment, BibTarget, Paper, PaperDraft, StorageAdapter } from "./core/types";
import { Library } from "./core/library";
import { moveOldPdfs, pdfLocation } from "./core/filing";
import { parseQuery, search, type SortBy } from "./core/search";
import { libraryToBibtex, paperToBibtex } from "./core/bibtex";
import { cite, CITE_STYLES, type CiteStyle } from "./core/cite";
import { TextIndex } from "./core/textsearch";
import { actions, allPlugins, importers, loadPluginFromUrl, lookups, storageProviders } from "./core/plugins";
import { exportSettings, importSettings, loadSettings, persistStorage, pluginUrls, saveSettings, storageConfig, type Settings } from "./core/settings";
import { matchPaperpilePdfs, PDF_DIR } from "./core/paperpile";
import { canFindOpenPdf, findOpenPdf, type OpenPdfOptions } from "./core/openpdf";
import { Reader } from "./reader/Reader";
import { PageReader } from "./reader/PageReader";
import { ObsidianPanel } from "./ObsidianPanel";
import { QuestionDialog, type Question } from "./QuestionDialog";
import { byUse, ChipPicker } from "./ChipPicker";
import { OfflinePanel } from "./OfflinePanel";
import { WritingPanel } from "./WritingPanel";
import { CitedByPanel } from "./CitedByPanel";
import { s2Id } from "./core/citedby";
import { STAGING } from "./core/version";
import { ChatsPanel, type Start } from "./ChatsPanel";
import { dockSize, useWide, type Place } from "./PanelFrame";
import { browserHistoryStore, chatsAbout, dayLabel, joinChat, KINDS, loadConversation, loadHistory, newConversationId, organizeConversation, removeConversation, saveConversation, titleOf, type Conversation, type Entry, type Organize, type Part } from "./core/history";
import { savedLabel, setAnswerStore } from "./core/answers";
import { chooseStyle, chosenStyles, findStyles, formatBibliography, styleIndex, type CslStyle } from "./core/csl";
import { CitationMap } from "./CitationMap";
import { doiOf } from "./core/citations";
import { FreshPanel } from "./FreshPanel";
import { ManuscriptPanel } from "./ManuscriptPanel";
import { EquationPanel } from "./EquationPanel";
import { SharedPanel } from "./SharedPanel";
import { CommandPalette, type Command } from "./CommandPalette";
import { InfoPanel, type InfoPage } from "./InfoPanel";
import { Welcome } from "./Welcome";
import { demoDrafts, isDemo, markDemoOffered, markWelcomed, wantsDemo, welcomed } from "./core/demo";
import { activeId, activeStorage, copyPapers, readInvite, sharedLibraries, type Invite } from "./core/shared";
import type { ManuscriptReport } from "./core/manuscript";
import { browserCache, offlineLimit, withOfflineCache, type OfflineStorage } from "./core/offline";
import { appAddress, dullabyBase, nightLink } from "./core/night";
import { bookmarklet, CAPTURE_KEYS, capturedInput, isPdf, SHARED_FILES_KEY, takeSharedFiles } from "./core/capture";
import { fallbackTitle, identifierIn } from "./core/pdfid";
import { allFolders, cleanFolder, folderTree, type FolderNode } from "./core/folders";
import { renderMarkdown } from "./core/markdown";
import { useMath } from "./core/math";
import { defaultBibPath, folderTargets, papersInFolder, runBibSync } from "./core/bibsync";
import { githubStorage } from "./plugins/storage-github";
import { crossref, doiOf as doiIn } from "./plugins/lookup";
import { aliasIds, filesOf, findPublished, mergeInto, mergedMark, pickKeeper, type Picks, type Published } from "./core/tidy";
import { LibraryScan, type Undo } from "./LibraryHealth";
import { loadHealth, publishedFromSaved, publishedToSaved, saveHealth, type SavedScan } from "./core/scanstore";
import { HEALTH_LABEL, SEVERITY, checkHealth, checkable, due, worst, type Health, type Notice } from "./core/health";
import { annotationsPath, serializeAnnotations } from "./core/annotations";
import { Icon, type IconName } from "./icons";
import { site } from "./core/site";
import { attachment, attachmentPath, fetchFile, fetchPdf, isPdfLink, pdfLinkFor, rememberPdfLink, sizeLabel, typeOf } from "./core/remotefile";
import { readSent, unsend, type Sent } from "./core/ereader";
import { keepLink, keptLink } from "./core/links";
import { fetchPage, hasPage, htmlPath, isPageFile, isWebLink, linkDraft, linkOnlyReason, markdownFile, markdownPath, pageDraft, pageFromFile, pageMarkdown, takePage, type FetchedPage } from "./core/webpage";
import { joinPages, textPath } from "./core/fulltext";
import { VersionLine } from "./Version";
import { checkStorage, reportForAssistant, type CheckReport } from "./core/storagecheck";

const library = new Library();

type SaveState = "idle" | "pending" | "saving" | "saved" | "merged" | "error" | "offline";

type Dockable = "chats" | "map";
const DOCKABLE: Dockable[] = ["chats", "map"];
const TOOL_NAMES: Record<Dockable, string> = { chats: "Chats", map: "Citation map" };
const PLACES_KEY = "lightkone.dock.places";
/** Where a tool was kept last on a wide screen, so a snapped tool comes back snapped. */
function lastPlace(t: Dockable): Place {
  try {
    const p = JSON.parse(localStorage.getItem(PLACES_KEY) || "{}")[t];
    if (p === "right" || p === "bottom" || p === "full") return p;
  } catch {
    // private window
  }
  return "modal";
}
function rememberPlace(t: Dockable, p: Place) {
  try {
    localStorage.setItem(PLACES_KEY, JSON.stringify({ ...JSON.parse(localStorage.getItem(PLACES_KEY) || "{}"), [t]: p }));
  } catch {
    // private window
  }
}

function download(name: string, text: string, type = "application/x-bibtex") {
  const url = URL.createObjectURL(new Blob([text], { type }));
  const a = Object.assign(document.createElement("a"), { href: url, download: name });
  a.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

/** Every file storage holds in the folders the papers' files are in, to find files gone missing. Null when storage can't list. */
async function listStoredFiles(storage: StorageAdapter): Promise<Set<string> | null> {
  const list = storage.listAll ?? storage.list;
  if (!list) return null;
  const dirs = new Set(library.papers.flatMap(filesOf).map((f) => (f.includes("/") ? `${f.split("/")[0]}/` : "")));
  const out = new Set<string>();
  for (const d of dirs) for (const k of await list.call(storage, d)) out.add(k);
  return out;
}

/**
 * Merge copies of a paper into one (Library health): the keeper takes what the
 * others add, the others go to the trash marked as merged into it. When the
 * main PDF comes from another copy, or the keeper has no highlights, the
 * highlights come too. Returns how to undo it.
 */
async function mergePapers(storage: StorageAdapter, keep: Paper, others: Paper[], picks: Picks, save: () => void): Promise<Undo> {
  const before = [keep, ...others].map((p) => structuredClone(p));
  const patch = mergeInto(keep, others, picks);
  const path = annotationsPath(keep.id);
  const had = await storage.read(path).catch(() => null);
  let wrote = false;
  if (!had) {
    const pdfFrom = !keep.pdf && patch.pdf ? others.find((o) => o.pdf === patch.pdf) : undefined;
    for (const o of pdfFrom ? [pdfFrom, ...others.filter((x) => x !== pdfFrom)] : others) {
      const notes = await storage.read(annotationsPath(o.id)).catch(() => null);
      if (notes) {
        await storage.write(path, new TextDecoder().decode(notes).replace(o.id, keep.id), "application/json");
        wrote = true;
        break;
      }
    }
  }
  library.update(keep.id, patch);
  const now = new Date().toISOString();
  others.forEach((o) => library.update(o.id, mergedMark(keep.id, now)));
  save();
  return async () => {
    library.restore(before);
    if (wrote) await (storage.remove ? storage.remove(path) : storage.write(path, serializeAnnotations(keep.id, []), "application/json"));
    save();
  };
}

const pdfOptions = (s: Settings): OpenPdfOptions => ({ email: s["pdfs.email"]?.trim(), service: s["pdfs.service"]?.trim() || undefined });

/** Point papers at PDFs copied from Paperpile's Drive folder. Returns how many were linked. */
async function linkPaperpilePdfs(storage: StorageAdapter): Promise<number> {
  const unlinked = library.papers.filter((p) => p.file && !p.pdf);
  if (!unlinked.length) return 0;
  const keys = await (storage.listAll ?? storage.list).call(storage, PDF_DIR).catch(() => [] as string[]);
  const found = matchPaperpilePdfs(unlinked, keys);
  for (const [id, path] of found) library.update(id, { pdf: path });
  return found.size;
}

const shortAuthors = (p: { authors?: string[] }) => {
  const a = (p.authors ?? []).map((x) => x.split(",")[0]);
  return a.length > 3 ? `${a[0]} et al.` : a.join(", ");
};

export function App() {
  const [settings, setSettings] = useState<Settings>(loadSettings);
  const [storage, setStorage] = useState<StorageAdapter | null>(null);
  const [version, setVersion] = useState(0);
  const [status, setStatus] = useState("Opening your library…");
  const [where, setWhere] = useState<string | null>(null);
  const [seededNote, setSeededNote] = useState("");
  const [bibNote, setBibNote] = useState("");
  const [syncing, setSyncing] = useState<string | null>(null);
  const [tidying, setTidying] = useState(false);
  const [saveState, setSaveState] = useState<SaveState>("idle");
  const [query, setQuery] = useState("");
  const [sort, setSort] = useState<SortBy>("added");
  const [selected, setSelected] = useState<string | null>(null);
  const [reading, setReading] = useState<string | null>(null);
  const [readingWeb, setReadingWeb] = useState<string | null>(null);
  const [panel, setPanel] = useState<"add" | "settings" | "ask" | "obsidian" | "writing" | "map" | "fresh" | "manuscript" | "equation" | "shared" | "palette" | "info" | "offline" | null>(null);
  const [writingTab, setWritingTab] = useState<"draft" | "cite" | "bib">("draft");
  const [citedBy, setCitedBy] = useState<string | null>(null);
  // Chats: every conversation with Claude, gathered by paper, in one panel.
  const [conversations, setConversations] = useState<Entry[]>([]);
  // Chats open as a window, or snapped to the right or bottom edge to stay beside your papers.
  const [places, setPlaces] = useState<Partial<Record<Dockable, Place>>>({});
  const [front, setFront] = useState<Partial<Record<"right" | "bottom", Dockable>>>({});
  // Each opening that carries something (a conversation to continue, papers handed over) starts the tool afresh.
  const [launch, setLaunch] = useState<Record<Dockable, { n: number; open?: string; start?: Start; paperId?: string }>>({ chats: { n: 0 }, map: { n: 0 } });
  // Chats opened from the reader show over it; a citation followed from Chats opens the reader over them.
  const [overReader, setOverReader] = useState(false);
  const wide = useWide();
  // Snapped tools are only for screens wide enough to show them beside the papers.
  const placeOf = (t: Dockable): Place | undefined => ((places[t] === "right" || places[t] === "bottom") && !wide ? "modal" : places[t]);
  const modalTool = DOCKABLE.some((t) => placeOf(t) === "modal" || placeOf(t) === "full");
  const [resultConv, setResultConv] = useState<string | null>(null);
  // PDFs kept on this device on purpose (Offline papers), by storage path.
  const [keptPdfs, setKeptPdfs] = useState<Map<string, number>>(new Map());
  const [infoPage, setInfoPage] = useState<InfoPage>("start");
  const [welcome, setWelcome] = useState(false);
  // A brand-new library in this browser gets an example paper once storage is open.
  const [demoPending, setDemoPending] = useState(false);
  const [readingPage, setReadingPage] = useState(0);
  // The passage a citation pointed to, highlighted when the reader opens.
  const [readingQuote, setReadingQuote] = useState<{ page: number; text: string } | undefined>(undefined);
  const [result, setResult] = useState<ActionResult | null>(null);
  const [question, setQuestion] = useState<Question | null>(null);
  const [lastAction, setLastAction] = useState<string | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const saveTimer = useRef<number | undefined>(undefined);
  const [manuscriptReports, setManuscriptReports] = useState<Map<string, ManuscriptReport>>(new Map());
  const [checking, setChecking] = useState(false);
  // An invite to a shared library, from a link's ?join=.
  const [invite, setInvite] = useState<Invite | null>(() => readInvite(location.search));
  // A shared library whose owner gave this person read access only.
  const [readOnly, setReadOnly] = useState(false);
  const readOnlyRef = useRef(false);
  // A paper shared to Lightkone, or sent by the bookmarklet, waiting for storage to open.
  const [captured, setCaptured] = useState<string | null>(() => capturedInput(location.search));
  // PDF files shared to the installed app (kept by the service worker) or dropped on the window.
  const [sharedFiles, setSharedFiles] = useState<File[]>([]);

  // Open storage whenever the chosen provider or its settings change.
  const providerId = settings["storage.provider"] || "browser";
  // One's own library, or the shared library open now.
  const active = activeStorage(settings);
  const storageKey = JSON.stringify(active.config) + active.providerId + (active.shared?.id ?? "");
  useEffect(() => {
    let cancelled = false;
    (async () => {
      for (const url of pluginUrls(settings)) {
        try {
          await loadPluginFromUrl(url);
        } catch (e) {
          setError(`Could not load the plugin at ${url}: ${(e as Error).message}`);
        }
      }
      const provider = storageProviders().find((p) => p.id === active.providerId) ?? storageProviders()[0];
      try {
        const remote = provider.create(active.config);
        // This browser's own storage is already offline; others keep an offline copy, one per library.
        const adapter = provider.id === "browser" ? remote : withOfflineCache(remote, browserCache(active.shared ? `lightkone-offline-${active.shared.id}` : undefined));
        library.storage = adapter;
        setStatus(active.shared ? `Opening ${active.shared.name}…` : `Opening your library from ${provider.label}…`);
        const { loaded, seeded, foldered } = await library.load();
        if (cancelled) return;
        readOnlyRef.current = (await adapter.access?.()) === "read";
        if (cancelled) return;
        setReadOnly(readOnlyRef.current);
        setStorage(adapter);
        (adapter as Partial<OfflineStorage>).kept?.().then((m) => !cancelled && setKeptPdfs(m)) ?? setKeptPdfs(new Map());
        setWhere(active.shared ? `${active.shared.name} (shared${readOnlyRef.current ? ", read only" : ""})` : provider.label);
        const linked = await linkPaperpilePdfs(adapter);
        if (cancelled) return;
        const offline = (adapter as Partial<OfflineStorage>).offline;
        setSeededNote(
          [
            offline ? " · offline copy, changes won't save until you're back online" : "",
            seeded ? ` · ${seeded} new from .bib files` : "",
            linked ? ` · ${linked} PDF${linked > 1 ? "s" : ""} linked from Paperpile` : "",
            foldered ? ` · ${foldered} paper${foldered > 1 ? "s" : ""} put in folders from Paperpile` : "",
          ].join(""),
        );
        if (!readOnlyRef.current) movePdfs(adapter);
        if (seeded || linked || foldered) {
          scheduleSave();
        } else if (library.bibSync.some((t) => t.tex !== undefined) && syncToken()) {
          // A manuscript may have changed since: bring its .bib in step.
          syncBibs();
        } else if (!loaded && !library.papers.length && !captured && !invite) {
          if (wantsDemo({ provider: provider.id, shared: Boolean(active.shared), loaded, papers: library.papers.length, arriving: false })) setDemoPending(true);
          if (welcomed()) setPanel("add");
          else setWelcome(true);
        }
      } catch (e) {
        if (cancelled) return;
        library.storage = null;
        library.papers = [];
        setStorage(null);
        setWhere(null);
        setStatus("Not connected");
        setError(`Could not open ${active.shared ? active.shared.name : provider.label}: ${(e as Error).message}`);
        setPanel(active.shared ? "shared" : "settings");
      }
      setVersion((v) => v + 1);
    })();
    return () => {
      cancelled = true;
    };
  }, [storageKey, settings["plugins.urls"]]);

  useEffect(() => library.onChange(() => setVersion((v) => v + 1)), []);

  /** Keep what a health check found on each paper. */
  function applyHealth(found: Map<string, Health>) {
    if (readOnlyRef.current || !found.size) return;
    found.forEach((health, id) => library.update(id, { health }));
    scheduleSave();
  }
  // Paper health: a little after the library opens, check the papers not checked for a month.
  useEffect(() => {
    if (!storage || readOnlyRef.current || settings["health.auto"] === "off") return;
    let stop = false;
    const timer = setTimeout(async () => {
      const todo = library.papers.filter((p) => due(p)).slice(0, 400);
      if (!todo.length) return;
      try {
        const found = await checkHealth(todo);
        if (!stop) applyHealth(found);
      } catch {
        // Offline, or a service is down: tried again next time the library opens.
      }
    }, 15000);
    return () => {
      stop = true;
      clearTimeout(timer);
    };
  }, [storage]);

  // The text inside each PDF, for search: loaded once per library, then kept in this browser.
  const [textVersion, setTextVersion] = useState(0);
  const textIndex = useMemo(() => (storage ? new TextIndex(storage, storageKey) : null), [storage]);
  useEffect(() => void textIndex?.load(() => setTextVersion((v) => v + 1)), [textIndex]);
  const [indexing, setIndexing] = useState<AbortController | null>(null);
  async function indexPdfs() {
    if (!textIndex) return;
    if (indexing) return indexing.abort();
    const stop = new AbortController();
    setIndexing(stop);
    try {
      const { extractText } = await import("./reader/view");
      const n = await textIndex.indexPdfs(library.papers, extractText, (done, total) => {
        setBusy(`Reading PDFs for search: ${done} of ${total}`);
        if (done % 10 === 0) setTextVersion((v) => v + 1);
      }, stop.signal);
      setBusy(null);
      setTextVersion((v) => v + 1);
      if (!stop.signal.aborted) setError(null);
    } finally {
      setIndexing(null);
      setBusy(null);
    }
  }

  /** Open a paper at a page from a panel; the panel waits underneath the reader. */
  function openAt(id: string, page: number, quote?: string) {
    const p = library.papers.find((x) => x.id === id);
    if (!p) return;
    setSelected(id);
    if (p.pdf && storage) {
      library.update(id, { opened: new Date().toISOString() });
      scheduleSave();
      setReadingPage(page);
      setReadingQuote(quote && page ? { page, text: quote } : undefined);
      setReading(id);
    } else setPanel(null);
  }

  useEffect(() => {
    if (!storage || !demoPending) return;
    setDemoPending(false);
    markDemoOffered();
    addDrafts(demoDrafts());
  }, [storage, demoPending]);
  const demos = library.papers.filter((p) => isDemo(p) && !p.trashed);
  const demo = demos[0];

  function closeWelcome() {
    markWelcomed();
    setWelcome(false);
  }

  // A link from an exported note, ?open=<paper id>&page=<n>, opens that paper at that page.
  useEffect(() => {
    if (!storage) return;
    const url = new URL(location.href);
    const id = url.searchParams.get("open");
    if (!id) return;
    const p = library.papers.find((x) => x.id === id);
    if (p) {
      setSelected(p.id);
      const page = Number(url.searchParams.get("page")) || 0;
      if (page && p.pdf) {
        setReadingPage(page);
        setReading(p.id);
      }
    }
    url.searchParams.delete("open");
    url.searchParams.delete("page");
    history.replaceState(null, "", url);
  }, [storage]);

  // PDFs shared to the app wait in the service worker's cache until the app opens.
  useEffect(() => {
    if (!new URLSearchParams(location.search).has(SHARED_FILES_KEY)) return;
    takeSharedFiles().then((files) => files.length && setSharedFiles(files));
  }, []);
  // Dropping PDFs or saved pages anywhere on the window adds them.
  useEffect(() => {
    const isFiles = (e: DragEvent) => e.dataTransfer?.types.includes("Files");
    const over = (e: DragEvent) => { if (isFiles(e)) e.preventDefault(); };
    const drop = (e: DragEvent) => {
      const pdfs = [...(e.dataTransfer?.files ?? [])].filter((f) => isPdf(f) || isPageFile(f));
      if (!pdfs.length || (e.target as HTMLElement).closest?.(".reader")) return;
      e.preventDefault();
      setSharedFiles(pdfs);
    };
    addEventListener("dragover", over);
    addEventListener("drop", drop);
    return () => { removeEventListener("dragover", over); removeEventListener("drop", drop); };
  }, []);
  useEffect(() => {
    if (sharedFiles.length && storage) setPanel("add");
  }, [sharedFiles, storage]);

  // Once storage is open, hand a captured paper to the Add panel and tidy the address bar.
  useEffect(() => {
    if (!captured || !storage) return;
    setPanel("add");
    const url = new URL(location.href);
    CAPTURE_KEYS.forEach((k) => url.searchParams.delete(k));
    history.replaceState(null, "", url);
  }, [captured, storage]);
  useEffect(() => {
    if (!new URLSearchParams(location.search).has(SHARED_FILES_KEY)) return;
    const url = new URL(location.href);
    url.searchParams.delete(SHARED_FILES_KEY);
    history.replaceState(null, "", url);
  }, []);

  /** Libraries from before papers/ keep PDFs under Paperpile/All Papers/: move them, once. */
  async function movePdfs(adapter: StorageAdapter) {
    try {
      const { repointed, removeOld } = await moveOldPdfs(adapter, library.papers, (done, total) => setSeededNote(` · moving PDFs to papers/ (${done} of ${total})`));
      for (const [id, pdf] of repointed) library.update(id, { pdf });
      // Papers from Paperpile's .bib find PDFs that were only now moved.
      const linked = await linkPaperpilePdfs(adapter);
      if (repointed.size || linked) await library.save();
      await removeOld();
      if (repointed.size || linked) setSeededNote(` · PDFs moved to papers/${linked ? `, ${linked} linked` : ""}`);
    } catch (e) {
      setError(`Could not move PDFs to papers/: ${(e as Error).message}. Nothing was removed; it will try again next time.`);
    }
  }

  function scheduleSave() {
    if (readOnlyRef.current) {
      setError("You can read this shared library but not change it. Its owner can give you write access where it lives.");
      return;
    }
    setSaveState("pending");
    clearTimeout(saveTimer.current);
    saveTimer.current = window.setTimeout(async () => {
      setSaveState("saving");
      try {
        setSaveState((await library.save()) ? "merged" : "saved");
      } catch (e) {
        if (navigator.onLine === false || (e instanceof TypeError && /fetch|network|load failed/i.test(e.message))) {
          setSaveState("offline");
          if (!offlineWarned.current) setError("No network: changes will be saved when you're back online, so keep Lightkone open until then. Highlights are kept on this device either way.");
          offlineWarned.current = true;
        } else {
          setSaveState("error");
          setError(`Could not save: ${(e as Error).message}`);
        }
        return;
      }
      if (library.bibSync.length) syncBibs();
    }, 1200);
  }

  const syncToken = () => settings["bibsync.token"] || (providerId === "github" ? settings["storage.github.token"] : "") || "";
  async function syncBibs() {
    const token = syncToken();
    if (!token) return setError("BibTeX sync needs a GitHub token: add one under Settings → BibTeX sync to GitHub.");
    const api = settings["storage.github.api"] || undefined;
    setChecking(true);
    const r = await runBibSync(library.bibSync, library.papers, (t) => githubStorage({ repo: t.repo, branch: t.branch, token, api })).finally(() => setChecking(false));
    if (r.manuscripts.size) setManuscriptReports((old) => new Map([...old, ...r.manuscripts]));
    if (r.errors.length) setError(`BibTeX sync failed for ${r.errors.join("; ")}`);
    if (r.written.length) setBibNote(` · .bib synced to ${r.written.join(", ")}`);
  }

  // A link to join a shared library opens the panel to join it, then leaves the address.
  useEffect(() => {
    if (!invite) return;
    setPanel("shared");
    const url = new URL(location.href);
    url.searchParams.delete("join");
    history.replaceState(null, "", url);
  }, []);

  /** Where each library lives, to copy papers between them. */
  const otherLibraries = () => [
    ...(active.shared ? [{ id: "", name: "My library" }] : []),
    ...sharedLibraries(settings).filter((l) => l.id !== active.shared?.id).map((l) => ({ id: l.id, name: l.name })),
  ];
  async function copyTo(target: string, papers: Paper[]) {
    if (!storage) return;
    const l = sharedLibraries(settings).find((x) => x.id === target);
    const pid = l ? l.provider : providerId;
    const provider = storageProviders().find((p) => p.id === pid);
    if (!provider) return setError("That library's storage is not available here.");
    setBusy(`Copying to ${l ? l.name : "your library"}`);
    try {
      const to = provider.create(l ? l.config : storageConfig(settings, pid));
      if ((await to.access?.()) === "read") throw new Error("you can only read that library");
      const n = await copyPapers(papers, storage, to, l ? settings["profile.name"]?.trim() || undefined : undefined);
      setBibNote(` · ${n ? `copied to ${l ? l.name : "your library"}` : "already there"}`);
    } catch (e) {
      setError(`Could not copy: ${(e as Error).message}`);
    } finally {
      setBusy(null);
    }
  }

  // Coming back to the tab, take in what was saved on another device or by Claude meanwhile.
  useEffect(() => {
    if (!storage) return;
    const check = () => {
      if (document.visibilityState !== "visible") return;
      library.refresh().then((n) => n && setSaveState((s) => (s === "pending" || s === "saving" ? s : "merged")), () => {});
      if (library.bibSync.some((t) => t.tex !== undefined) && syncToken()) syncBibs();
    };
    document.addEventListener("visibilitychange", check);
    return () => document.removeEventListener("visibilitychange", check);
  }, [storage]);

  // Warn before closing with unsaved changes.
  useEffect(() => {
    const warn = (e: BeforeUnloadEvent) => {
      if (saveState === "pending" || saveState === "saving" || saveState === "offline") e.preventDefault();
    };
    addEventListener("beforeunload", warn);
    return () => removeEventListener("beforeunload", warn);
  }, [saveState]);

  const words = useMemo(() => parseQuery(query).words, [query]);
  const visible = useMemo(
    () => search(library.papers, query, sort, textIndex ? (id, w) => textIndex.hit(id, w) !== null : undefined),
    [version, query, sort, textVersion, textIndex],
  );
  const unindexed = useMemo(() => (textIndex && words.length ? textIndex.missing(library.papers).length : 0), [textIndex, textVersion, version, words.length > 0]);
  const tags = useMemo(() => library.tagCounts(), [version]);
  const tree = useMemo(() => folderTree(library.papers), [version]);
  const counts = useMemo(() => {
    const live = library.papers.filter((p) => !p.trashed);
    return { all: live.length, starred: live.filter((p) => p.starred).length, recent: live.filter((p) => p.opened).length, trash: library.papers.length - live.length };
  }, [version]);
  const [tagFilter, setTagFilter] = useState("");
  // On a phone the sidebar is a drawer; picking something in it closes it.
  const [sideOpen, setSideOpen] = useState(false);
  const pick = (q: string) => {
    setQuery(q);
    setSideOpen(false);
  };
  const [allTags, setAllTags] = useState(false);
  // Big imported libraries carry hundreds of publisher keywords: show the most used first.
  const matchingTags = useMemo(
    () => (tagFilter ? tags.filter(([t]) => t.toLowerCase().includes(tagFilter.toLowerCase())) : tags),
    [tags, tagFilter],
  );
  const shownTags = useMemo(() => {
    if (allTags || tagFilter || matchingTags.length <= 40) return matchingTags;
    const top = new Set([...matchingTags].sort((a, b) => b[1] - a[1]).slice(0, 30).map(([t]) => t));
    return matchingTags.filter(([t]) => top.has(t));
  }, [matchingTags, allTags, tagFilter]);
  const paper = library.papers.find((p) => p.id === selected) ?? null;
  const searchRef = useRef<HTMLInputElement>(null);

  // Keys: "/" searches, j and k move through the list, Escape closes the paper.
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const t = e.target as HTMLElement;
      if (panel || citedBy || modalTool || welcome || tidying || syncing !== null || reading || e.metaKey || e.ctrlKey || e.altKey) return;
      if (t.closest("input, textarea, select, [contenteditable]")) return;
      if (e.key === "/") {
        e.preventDefault();
        searchRef.current?.focus();
      } else if (e.key === "?") {
        e.preventDefault();
        setInfoPage("start");
        setPanel("info");
      } else if (e.key === "Escape" && selected) {
        setSelected(null);
      } else if (e.key === "j" || e.key === "k") {
        const shown = visible.slice(0, 500);
        if (!shown.length) return;
        const i = shown.findIndex((p) => p.id === selected);
        const next = shown[Math.max(0, Math.min(shown.length - 1, i < 0 ? 0 : i + (e.key === "j" ? 1 : -1)))];
        setSelected(next.id);
        setResult(null);
        document.querySelector(`.papers li:nth-child(${shown.indexOf(next) + 1})`)?.scrollIntoView({ block: "nearest" });
      }
    };
    addEventListener("keydown", onKey);
    return () => removeEventListener("keydown", onKey);
  }, [visible, selected, panel, citedBy, modalTool, welcome, tidying, syncing, reading]);

  // Ctrl/⌘ J starts a chat about the paper in front of you, from anywhere, the reader too.
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (!(e.metaKey || e.ctrlKey) || e.altKey || e.key.toLowerCase() !== "j") return;
      e.preventDefault();
      const about = reading ?? readingWeb ?? selected;
      openChats({ start: { mode: "ask", ids: about ? [about] : undefined } });
    };
    addEventListener("keydown", onKey);
    return () => removeEventListener("keydown", onKey);
  });

  // Ctrl/⌘ K opens the command palette from anywhere but the reader.
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (!(e.metaKey || e.ctrlKey) || e.altKey || e.key.toLowerCase() !== "k" || reading) return;
      e.preventDefault();
      setSideOpen(false);
      setPanel((p) => (p === "palette" ? null : "palette"));
    };
    addEventListener("keydown", onKey);
    return () => removeEventListener("keydown", onKey);
  }, [reading]);

  function updateSettings(next: Settings) {
    setSettings(next);
    saveSettings(next);
    persistStorage();
  }

  function addDrafts(drafts: PaperDraft[], fetchPdfs = true): Paper[] {
    if (readOnlyRef.current) {
      scheduleSave();
      return [];
    }
    // In a shared library, papers say who added them.
    const by = active.shared && settings["profile.name"]?.trim();
    const { added, updated } = library.merge(by ? drafts.map((d) => ({ by, ...d })) : drafts);
    if (added.length || updated.length) scheduleSave();
    // Fetch free PDFs in the background; a big .bib import is left alone.
    if (fetchPdfs && settings["pdfs.auto"] !== "off" && added.length <= 20) added.forEach((p) => getPdf(p, true));
    // A web page that was just looked up is saved with the copy already fetched.
    added.filter((p) => hasPage(p.url)).forEach((p) => savePage(p, true));
    return added;
  }

  /** Save a web page: its raw HTML, its text as Markdown, and that text for search and Ask. */
  async function savePage(p: Paper, quiet = false, given?: FetchedPage): Promise<boolean> {
    if (!storage || !p.url) return false;
    if (!quiet) setBusy("Saving the page");
    try {
      const page = given ?? takePage(p.url) ?? (await fetchPage(p.url));
      const doc = new DOMParser().parseFromString(page.html, "text/html");
      const text = markdownFile(p, await pageMarkdown(doc, page.url));
      const html = htmlPath(p.id);
      const markdown = markdownPath(p.id);
      await storage.write(html, page.html, "text/html; charset=utf-8");
      await storage.write(markdown, text, "text/markdown; charset=utf-8");
      library.update(p.id, { html, markdown });
      scheduleSave();
      const plain = joinPages([text]);
      await storage.write(textPath(p.id), plain, "text/plain; charset=utf-8");
      await textIndex?.add(p.id, plain);
      setTextVersion((v) => v + 1);
      return true;
    } catch (e) {
      if (!quiet) setError(`Could not save the page: ${(e as Error).message}`);
      return false;
    } finally {
      if (!quiet) setBusy(null);
    }
  }

  /** Add a paper with its PDF file; a paper already in the library gets the PDF if it has none. */
  async function addWithPdf(draft: PaperDraft, bytes: Uint8Array): Promise<{ outcome: "added" | "attached" | "had"; paper: Paper }> {
    const added = addDrafts([draft], false);
    const p = added[0] ?? library.findDuplicate(draft);
    if (!storage || !p) throw new Error("Could not add it to the library.");
    if (p.pdf) return { outcome: "had", paper: p };
    const where = pdfLocation(p, library.papers);
    await storage.write(where.pdf, bytes, "application/pdf");
    library.update(p.id, where);
    scheduleSave();
    if (added.length) setSelected(p.id);
    return { outcome: added.length ? "added" : "attached", paper: p };
  }

  /**
   * Keep files with a paper. The first PDF of a paper with none becomes its PDF,
   * the one Read opens; everything else (further PDFs, supplements, data, slides)
   * is kept beside it as an attachment.
   */
  async function attachFiles(id: string, files: { bytes: Uint8Array; name: string; type?: string; from?: string }[]): Promise<void> {
    if (!storage) throw new Error("Choose where your library lives first.");
    for (const f of files) {
      const p = library.papers.find((q) => q.id === id);
      if (!p) return;
      const type = typeOf(f.name, f.type);
      if (!p.pdf && type === "application/pdf") {
        const where = pdfLocation(p, library.papers);
        await storage.write(where.pdf, f.bytes, "application/pdf");
        library.update(p.id, where);
      } else {
        const path = attachmentPath(p, f.name, library.papers);
        await storage.write(path, f.bytes, type);
        library.update(p.id, { attachments: [...(p.attachments ?? []), attachment(path, f.name, f.bytes, type, f.from)] });
      }
      scheduleSave();
    }
  }

  /** Take a file off a paper; its copy in storage goes too, where storage allows. */
  async function removeAttachment(id: string, a: Attachment) {
    const p = library.papers.find((q) => q.id === id);
    if (!p) return;
    library.update(id, { attachments: (p.attachments ?? []).filter((x) => x.path !== a.path) });
    scheduleSave();
    await storage?.remove?.(a.path).catch(() => undefined);
  }

  /** Make an attached PDF the paper's PDF (the one Read opens); the old one becomes an attachment. */
  function makeMainPdf(id: string, a: Attachment) {
    const p = library.papers.find((q) => q.id === id);
    if (!p) return;
    const rest = (p.attachments ?? []).filter((x) => x.path !== a.path);
    const old = p.pdf ? [{ path: p.pdf, name: p.pdf.split("/").pop()!, type: "application/pdf", added: p.added }] : [];
    library.update(id, { pdf: a.path, file: a.path.startsWith(PDF_DIR) ? a.path.slice(PDF_DIR.length) : p.file, attachments: [...old, ...rest] });
    scheduleSave();
  }

  /** Add a page saved from the browser; a page already in the library (kept as a link, say) gets the copy if it has none. */
  async function addSavedPage(page: FetchedPage): Promise<{ outcome: "added" | "attached" | "had"; paper: Paper }> {
    const draft = pageDraft(new DOMParser().parseFromString(page.html, "text/html"), page.url);
    const plain = (u?: string) => u?.replace(/^https?:\/\/(www\.)?/i, "").replace(/[/#?]+$/, "");
    const existing = library.papers.find((q) => q.url && (plain(q.url) === plain(page.url) || plain(q.url) === plain(draft.url))) ?? library.findDuplicate(draft);
    if (existing?.html) return { outcome: "had", paper: existing };
    // A page kept as a link has a title made from its address; the page itself says better.
    if (existing?.url && existing.title === linkDraft(existing.url).title) {
      const { title, authors, year, venue, abstract } = draft;
      library.update(existing.id, { title, authors, year, venue, abstract });
    }
    const p = existing ?? addDrafts([draft], false)[0];
    if (!storage || !p) throw new Error("Could not add it to the library.");
    if (!(await savePage(p.url ? p : { ...p, url: draft.url }, true, page))) throw new Error("Could not save the page.");
    setSelected(p.id);
    return { outcome: existing ? "attached" : "added", paper: p };
  }

  /** Download a free PDF into storage. Quiet when it runs on its own. */
  async function getPdf(p: Paper, quiet = false): Promise<boolean> {
    const pageLink = pdfLinkFor(p);
    if (!storage || p.pdf || !(canFindOpenPdf(p, pdfOptions(settings)) || pageLink)) return false;
    if (!quiet) setBusy("Looking for a free PDF");
    try {
      let bytes = canFindOpenPdf(p, pdfOptions(settings)) ? await findOpenPdf(p, pdfOptions(settings)) : null;
      // No open copy: the PDF the paper's own page links, when it was added from that page.
      if (!bytes && pageLink) bytes = (await fetchPdf(pageLink).catch(() => null))?.bytes ?? null;
      // It may have got a PDF another way while this looked.
      if (library.papers.find((q) => q.id === p.id)?.pdf) return true;
      if (!bytes) {
        if (!quiet) setError(`No free PDF found for "${p.title}".`);
        return false;
      }
      const { pdf, file } = pdfLocation(p, library.papers);
      await storage.write(pdf, bytes, "application/pdf");
      library.update(p.id, { pdf, file });
      scheduleSave();
      return true;
    } catch (e) {
      if (!quiet) setError(`Could not get the PDF: ${(e as Error).message}`);
      return false;
    } finally {
      if (!quiet) setBusy(null);
    }
  }

  const running = useRef(new Set<string>());
  async function runAction(id: string, p: Paper, fresh = false) {
    // Asking Claude about a paper is a chat, kept and carried on in Chats.
    if (id === "claude.ask") return openChats({ start: { mode: "ask", ids: [p.id] } });
    const action = actions().find((a) => `${a.plugin}.${a.id}` === id);
    if (!action) return;
    // A second press while the first is still working would ask (and pay) twice.
    const runKey = `${id} ${p.id}`;
    if (running.current.has(runKey)) return;
    // A summary already in the paper's chat is shown at once, not asked for again (Summarize again asks afresh).
    if (id === "claude.summarize" && !fresh && historyStore) {
      const kept = await keptSummary(p.id).catch(() => null);
      if (kept) {
        setError(null);
        setResult({ kind: "text", title: "Summary", text: kept.text, saved: kept.at, again: "Summarize again" });
        setResultConv(kept.chat);
        return;
      }
    }
    setLastAction(id);
    running.current.add(runKey);
    setBusy(action.label);
    setError(null);
    try {
      const r = await action.run(p, {
        settings,
        storage,
        library: library.papers,
        open: (url) => window.open(url, "_blank", "noopener"),
        fresh,
        ask: (title, placeholder) =>
          new Promise((resolve) => {
            setBusy(null);
            setQuestion({
              title,
              placeholder,
              answer: (text) => {
                setQuestion(null);
                if (text) setBusy(action.label);
                resolve(text);
              },
            });
          }),
      });
      if (r.kind !== "none") setResult(r);
      setResultConv(null);
      // What Claude says about a paper is kept in Chats, where it can be followed up.
      // A saved summary is already in Chats: open that one rather than listing it twice.
      if (r.kind === "text" && action.plugin === "claude") {
        const now = new Date().toISOString();
        const c: Conversation = {
          id: newConversationId(),
          kind: "paper",
          title: r.title === "Summary" ? `Summary of ${p.title}` : r.title,
          created: now,
          updated: now,
          papers: [p.id],
          preview: "",
          turns: [{ role: "user", text: r.title === "Summary" ? "Summarize this paper." : r.title }, { role: "assistant", text: r.text }],
          paperId: p.id,
        };
        // Joins the paper's running chat; the same summary already there isn't added again.
        joinPaperChat(c, setResultConv);
      }
    } catch (e) {
      setError((e as Error).message);
    } finally {
      running.current.delete(runKey);
      setBusy(null);
    }
  }

  const about = (page: InfoPage) => () => {
    setSideOpen(false);
    setInfoPage(page);
    setPanel("info");
  };
  const go = (p: NonNullable<typeof panel>) => () => {
    setSideOpen(false);
    setPanel(p);
  };
  // The tools, by group: listed in the sidebar and found by the command palette.
  const hasPapers = library.papers.length > 0;
  const offlineStore = storage && "keep" in storage ? (storage as OfflineStorage) : null;
  // Back online: write highlights made offline, and changes that couldn't be saved.
  const offlineWarned = useRef(false);
  const saveStateRef = useRef(saveState);
  saveStateRef.current = saveState;
  useEffect(() => {
    if (!offlineStore) return;
    const back = () => {
      offlineStore.flush().catch(() => {});
      offlineWarned.current = false;
      if (saveStateRef.current === "error" || saveStateRef.current === "offline") scheduleSave();
    };
    if (navigator.onLine !== false) back();
    addEventListener("online", back);
    return () => removeEventListener("online", back);
  }, [offlineStore]);
  async function keepOffline(papers: Paper[], onProgress?: (done: number, total: number) => void, signal?: AbortSignal): Promise<string> {
    if (!offlineStore) return "";
    navigator.storage?.persist?.().catch(() => {});
    const withPdf = papers.filter((p) => p.pdf);
    const r = await offlineStore.keep(withPdf.map((p) => p.pdf!), offlineLimit(), onProgress, signal);
    // Highlights and notes come along, so they show offline too.
    for (const p of withPdf) await offlineStore.read(annotationsPath(p.id)).catch(() => null);
    setKeptPdfs(await offlineStore.kept());
    return [
      `Kept ${r.added} ${r.added === 1 ? "paper" : "papers"} on this device.`,
      r.failed ? `${r.failed} could not be downloaded; try again when the connection is better.` : "",
      r.full ? "Stopped at the space limit: raise it, or remove some papers." : "",
      signal?.aborted ? "Stopped." : "",
    ].filter(Boolean).join(" ");
  }
  async function releaseOffline(paths: string[]) {
    if (!offlineStore) return;
    await offlineStore.release(paths);
    setKeptPdfs(await offlineStore.kept());
  }

  // Your conversations live with your own library. In a shared or read-only one they stay in this browser, so the group never sees them.
  const historyStore = useMemo<StorageAdapter | null>(
    () => (!storage ? null : active.shared || readOnly ? browserHistoryStore(active.shared?.id ?? "read-only") : storage),
    [storage, readOnly, active.shared?.id],
  );
  useEffect(() => {
    setConversations([]);
    if (historyStore) loadHistory(historyStore).then(setConversations, () => {});
    // Claude's answers are kept beside the chats, so the same request isn't paid for twice.
    setAnswerStore(historyStore);
  }, [historyStore]);
  const historyQueue = useRef<Promise<unknown>>(Promise.resolve());
  function record(c: Conversation) {
    if (!historyStore) return;
    // One at a time, so the list never loses a conversation saved a moment before.
    historyQueue.current = historyQueue.current
      .then(() => saveConversation(historyStore, c))
      .then(setConversations, (e) => setError(`Could not keep this chat: ${(e as Error).message}`));
  }
  // Summaries and explanations join the paper's running chat, so talk about a paper is one conversation that carries on.
  const conversationsRef = useRef(conversations);
  conversationsRef.current = conversations;
  const joined = useRef(new Map<string, Part>());
  function joinPaperChat(c: Conversation, shown?: (chatId: string) => void) {
    if (!historyStore || !c.paperId) return record(c);
    const store = historyStore;
    const paperId = c.paperId;
    historyQueue.current = historyQueue.current
      .then(async () => {
        const part = joined.current.get(c.id);
        const id = part?.chat ?? chatsAbout(conversationsRef.current, aliasIds(library.papers, paperId))[0]?.id;
        const run = id ? await loadConversation(store, id).catch(() => null) : null;
        if (!run) {
          // The first word about this paper starts its running chat.
          joined.current.set(c.id, { chat: c.id, start: 0, len: c.turns.length });
          shown?.(c.id);
          return saveConversation(store, { ...c, kind: "paper" });
        }
        // The picture went to Claude once; the chat keeps the words.
        const turns = c.turns.map((t) => ({ ...t, text: t.text.replace("\n\nThe picture shows the same part of the page as typeset.", "") }));
        const j = joinChat(run, turns, c.updated, part);
        shown?.(run.id);
        if (!j) return null;
        joined.current.set(c.id, j.part);
        return saveConversation(store, j.conv);
      })
      .then(
        (es) => {
          if (!es) return;
          // Seen at once by the next summary or explanation in the queue, before the list redraws.
          conversationsRef.current = es;
          setConversations(es);
        },
        (e) => setError(`Could not keep this chat: ${(e as Error).message}`),
      );
  }
  /** The latest summary in any of the paper's chats. */
  async function keptSummary(paperId: string): Promise<{ text: string; at: string; chat: string } | null> {
    if (!historyStore) return null;
    for (const e of chatsAbout(conversationsRef.current, aliasIds(library.papers, paperId))) {
      const c = await loadConversation(historyStore, e.id);
      const turns = c?.turns ?? [];
      for (let i = turns.length - 2; i >= 0; i--) {
        if (turns[i].role === "user" && turns[i].text === "Summarize this paper." && turns[i + 1].role === "assistant") {
          return { text: turns[i + 1].text, at: c!.updated, chat: c!.id };
        }
      }
    }
    return null;
  }
  function forget(id: string) {
    if (!historyStore) return;
    historyQueue.current = historyQueue.current.then(() => removeConversation(historyStore, id)).then(setConversations, () => {});
  }
  function organize(id: string, change: Organize) {
    if (!historyStore) return;
    // Shown at once; kept in storage in turn.
    setConversations((es) => es.map((e) => (e.id === id ? { ...e, ...change } : e)));
    historyQueue.current = historyQueue.current.then(() => organizeConversation(historyStore, id, change)).then(setConversations, () => {});
  }
  /** Open Chats: on a conversation, on a new chat, or on the list (of one paper's chats). */
  function openChats(at: { open?: string; start?: Start; paperId?: string } = {}) {
    setOverReader(Boolean(reading || readingWeb));
    openTool("chats", at);
  }
  /** Open a tool where it was last kept; `init` starts it afresh on a conversation or on papers. */
  function openTool(t: Dockable, init?: { open?: string; start?: Start; paperId?: string }) {
    if (init) setLaunch((l) => ({ ...l, [t]: { n: l[t].n + 1, ...init } }));
    placeTool(t, places[t] ?? lastPlace(t));
    setPanel(null);
    setSideOpen(false);
  }
  function placeTool(t: Dockable, place: Place) {
    setPlaces((p) => {
      const next = { ...p, [t]: place };
      // One window at a time; snapped tools stay.
      if (place === "modal" || place === "full") for (const o of DOCKABLE) if (o !== t && (next[o] === "modal" || next[o] === "full")) delete next[o];
      return next;
    });
    if (place === "right" || place === "bottom") setFront((f) => ({ ...f, [place]: t }));
    if (wide || place === "modal" || place === "full") rememberPlace(t, place);
  }
  function closeTool(t: Dockable) {
    const was = places[t];
    setPlaces((p) => {
      const next = { ...p };
      delete next[t];
      return next;
    });
    if (was === "right" || was === "bottom") setFront((f) => ({ ...f, [was]: DOCKABLE.find((o) => o !== t && places[o] === was) }));
  }
  // The app and the reader make room for what is snapped.
  useEffect(() => {
    const root = document.documentElement.style;
    for (const where of ["right", "bottom"] as const) {
      const used = DOCKABLE.some((t) => placeOf(t) === where);
      root.setProperty(`--dock-${where}`, used ? `${dockSize(where)}px` : "0px");
    }
  }, [places, wide]);
  const dockProps = (t: Dockable) => {
    const place = placeOf(t)!;
    if (place === "modal" || place === "full") return { place, hidden: Boolean(reading || readingWeb) && !overReader, front: overReader, onPlace: (p: Place) => placeTool(t, p), onClose: () => closeTool(t) };
    // Tools snapped to the same edge share it as tabs.
    const mates = DOCKABLE.filter((o) => placeOf(o) === place);
    const lead = front[place] && mates.includes(front[place]!) ? front[place]! : mates[0];
    return {
      place,
      hidden: lead !== t,
      tabs: mates.map((o) => ({ label: TOOL_NAMES[o], active: lead === o, onClick: () => setFront((f) => ({ ...f, [place]: o })) })),
      onPlace: (p: Place) => placeTool(t, p),
      onClose: () => closeTool(t),
    };
  };

  const tools: Tool[] = [
    { id: "fresh", group: "Discover", label: "New on arXiv", icon: "sparkle", hint: "Each day's arXiv preprints near your library", show: Boolean(storage && hasPapers), run: go("fresh") },
    { id: "map", group: "Discover", label: "Citation map", icon: "link", hint: "Which of your papers cite which, branch out from root papers, and what they cite that you don't have", show: Boolean(storage && hasPapers), run: () => openTool("map") },
    { id: "dullaby", group: "Discover", label: "Read at night in Dullaby", icon: "moon", hint: "Opens Dullaby with your library, so it finds papers near yours", show: hasPapers, run: () => window.open(nightLink(dullabyBase(settings), library.papers, appAddress(location.href)), "_blank", "noopener") },
    { id: "equation", group: "Discover", label: "Search by equation", icon: "sigma", hint: "Find the papers that use an equation", show: Boolean(storage && library.papers.some((p) => p.arxiv)), run: go("equation") },
    { id: "chats", group: "Discover", label: "Chats", icon: "chat", hint: "Every conversation with Claude, gathered by paper: carry on, rename, pin, find", show: Boolean(historyStore), run: () => openChats() },
    { id: "compare", group: "Discover", label: "Compare papers", icon: "table", hint: "A table of methods and results, where papers agree or disagree, a review draft", show: hasPapers, run: () => openChats({ start: { mode: "table" } }) },
    { id: "citedraft", group: "Write", label: "Cite my draft", icon: "edit", hint: "Find the claims in a .tex that cite nothing, and cite them", show: hasPapers, run: () => { setWritingTab("draft"); go("writing")(); } },
    { id: "writing", group: "Write", label: "Writing helpers", icon: "book", hint: "What to cite for a sentence; a .bib for a manuscript", show: hasPapers, run: () => { setWritingTab("cite"); go("writing")(); } },
    { id: "manuscript", group: "Write", label: "Watch my manuscript", icon: "sync", hint: "Keep a LaTeX manuscript's .bib in step with what it cites", show: Boolean(storage), run: go("manuscript") },
    { id: "obsidian", group: "Write", label: "Export to Obsidian", icon: "file", hint: "Highlights and notes as Markdown notes", show: Boolean(storage), run: go("obsidian") },
    { id: "tidy", group: "Organize", label: "Library health", icon: "broom", hint: "Tidy up: scan for duplicates and entries with no link, PDF or details, merge duplicates, published versions of preprints, retractions", show: Boolean(storage), run: () => { setTidying(true); setSideOpen(false); } },
    { id: "offline", group: "Organize", label: "Offline papers", icon: "download", hint: "Choose PDFs to keep on this device, for reading with no network", show: Boolean(offlineStore && library.papers.some((p) => p.pdf)), run: go("offline") },
    { id: "shared", group: "Organize", label: "Shared libraries", icon: "users", hint: "Libraries shared with a group", show: true, run: go("shared") },
  ].filter((t) => t.show) as Tool[];
  const commands: Command[] = [
    ...(storage && !readOnly ? [{ id: "add", group: "Actions", label: "Add paper", icon: "plus", keywords: "new import arxiv doi bibtex", run: () => setPanel("add") } as Command] : []),
    ...(hasPapers ? [{ id: "ask", group: "Actions", label: "Ask about papers", icon: "sparkle", keywords: "question claude ai", run: () => openChats({ start: { mode: "ask" } }) } as Command] : []),
    ...(hasPapers
      ? ([
          ["table", "Compare papers in a table", "extract columns csv methods results"],
          ["weigh", "Where papers agree or disagree", "claim evidence contradict support"],
          ["review", "Draft a literature review", "related work latex markdown"],
        ] as const).map(([tab, label, keywords]) => ({ id: `compare:${tab}`, group: "Actions", label, icon: "table" as IconName, keywords, run: () => openChats({ start: { mode: tab } }) }) as Command)
      : []),
    { id: "search", group: "Actions", label: "Search the library", icon: "search", keywords: "find filter", run: () => setTimeout(() => searchRef.current?.focus()) },
    ...(visible.length
      ? [{
          id: "reflist",
          group: "Actions",
          label: `Copy papers in view as a reference list (${chosenStyles()[0]?.title ?? "APS"})`,
          icon: "copy",
          keywords: "bibliography references csl style journal format",
          run: () => {
            const style = chosenStyles()[0] ?? { id: "american-physics-society" };
            setBusy("Formatting the reference list");
            formatBibliography(visible.filter((p) => !p.trashed), style.id)
              .then((list) => navigator.clipboard?.writeText(list.join("\n")))
              .then(() => setError(null), (e) => setError((e as Error).message))
              .finally(() => setBusy(null));
          },
        } as Command]
      : []),
    ...(visible.length ? [{ id: "bib", group: "Actions", label: "Export papers in view as .bib", icon: "download", keywords: "bibtex download", run: () => download("library.bib", libraryToBibtex(visible)) } as Command] : []),
    { id: "theme", group: "Actions", label: `Theme: ${THEME_NAMES[nextTheme(currentTheme())]}`, icon: "moon", hint: `Now: ${THEME_NAMES[currentTheme()]}`, keywords: "dark light mode appearance", run: () => chooseTheme(nextTheme(currentTheme())) },
    { id: "settings", group: "Actions", label: "Settings", icon: "settings", keywords: "storage key preferences claude openalex", run: () => setPanel("settings") },
    { id: "help:start", group: "Help", label: "Help: start here", icon: "help", keywords: "getting started intro onboarding", run: about("start") },
    { id: "help:guide", group: "Help", label: "Guide: how to do things", icon: "help", keywords: "help howto manual faq", run: about("guide") },
    { id: "help:docs", group: "Help", label: "Documentation", icon: "book", keywords: "docs manual paperpile migrate storage r2 s3 github", run: () => window.open("../docs/", "_blank", "noopener") },
    { id: "help:paperpile", group: "Help", label: "Moving from Paperpile", icon: "book", keywords: "docs import migrate bibtex", run: () => window.open("../docs/paperpile.html", "_blank", "noopener") },
    { id: "help:tour", group: "Help", label: "Welcome tour", icon: "help", keywords: "onboarding intro help", run: () => { setSideOpen(false); setWelcome(true); } },
    { id: "about:how", group: "Help", label: "How Lightkone works", icon: "info", keywords: "about storage server", run: about("how") },
    { id: "about:data", group: "Help", label: "Your data: what is processed where", icon: "info", keywords: "privacy about", run: about("data") },
    { id: "about:keys", group: "Help", label: "Keyboard shortcuts", icon: "info", keywords: "keys help", run: about("keys") },
    ...tools.map((t) => ({ id: t.id, group: t.group, label: t.label, icon: t.icon, hint: t.hint, run: t.run })),
    ...(
      [
        ["", "All papers", "library"],
        ["is:starred", "Starred", "star"],
        ["is:recent", "Recently read", "clock"],
        ...(counts.trash ? [["is:trash", "Trash", "trash"]] : []),
      ] as [string, string, IconName][]
    ).map(([q, label, icon]) => ({ id: `view:${q}`, group: "Go to", label, icon, run: () => pick(q) })),
    ...allFolders(library.papers.filter((p) => !p.trashed)).map((f) => ({ id: `in:${f}`, group: "Folders", label: f, icon: "folder" as IconName, onlyWhenTyped: true, run: () => pick(`in:"${f}"`) })),
    ...tags.map(([t, n]) => ({ id: `tag:${t}`, group: "Tags", label: t, icon: "tag" as IconName, hint: `${n} ${n === 1 ? "paper" : "papers"}`, onlyWhenTyped: true, run: () => pick(`tag:"${t}"`) })),
  ];

  const saveLabel = { idle: "", pending: "Unsaved", saving: "Saving…", saved: "Saved", merged: "Synced", error: "Not saved", offline: "Offline, saves later" }[saveState];
  const view = viewTitle(query);

  return (
    <div class={`app ${paper ? "has-detail" : ""}`}>
      <header class="top">
        <button class="icon-btn browse" onClick={() => setSideOpen(!sideOpen)} aria-expanded={sideOpen} aria-label="Folders and tags">
          <Icon name="menu" />
        </button>
        <div class="brand">
          <img class="logo" src="../icon.svg" alt="" />
          <span class="brand-name">Lightkone</span>
          {STAGING && <span class="chip staging" title="Every merge comes here first; the live site gets it with the next release. Your library and settings here are separate from the live site's.">Staging</span>}
        </div>
        <label class="search">
          <Icon name="search" />
          <input
            ref={searchRef}
            type="search"
            placeholder='Search, or tag:"…" author:… year:2019-2021'
            aria-label="Search the library"
            value={query}
            onInput={(e) => setQuery(e.currentTarget.value)}
            onKeyDown={(e) => e.key === "Escape" && (setQuery(""), e.currentTarget.blur())}
          />
          {!query && <kbd>/</kbd>}
        </label>
        <div class="top-actions">
          {saveLabel && (
            <span class={`save ${saveState}`} role="status" aria-label={saveLabel} title={saveState === "merged" ? "Merged with changes saved on another device or by Claude" : saveLabel}>
              {saveState === "saved" && <Icon name="check" size={14} />}
              {saveState === "merged" && <Icon name="sync" size={14} />}
              <span class="save-text">{saveLabel}</span>
            </span>
          )}
          <button class="icon-btn" onClick={() => setPanel("palette")} title={`Find a tool, folder, tag or paper (${MOD}K)`} aria-label="Commands">
            <Icon name="command" />
          </button>
          <button class="icon-btn" onClick={() => openChats()} disabled={!historyStore} title="Chats: every conversation with Claude, by paper" aria-label="Chats">
            <Icon name="chat" />
          </button>
          <button class="ask-btn" onClick={() => openChats({ start: { mode: "ask" } })} disabled={!library.papers.length} title={`Ask a question about papers you choose (${MOD}J asks about the paper in front of you)`}>
            <Icon name="sparkle" />
            <span class="label">Ask</span>
          </button>
          <button class="primary add" onClick={() => setPanel("add")} disabled={!storage || readOnly} title={readOnly ? "This shared library is read only for you" : undefined}>
            <Icon name="plus" />
            <span class="label">Add paper</span>
          </button>
          <button class="icon-btn hide-phone" onClick={() => download("library.bib", libraryToBibtex(visible))} disabled={!visible.length} title="Export the papers in view as BibTeX" aria-label="Export .bib">
            <Icon name="download" />
          </button>
          <ThemeButton class="hide-phone" />
          <button class="icon-btn" onClick={about("start")} title="Help (?)" aria-label="Help">
            <Icon name="help" />
          </button>
          <button class="icon-btn" onClick={() => setPanel("settings")} title="Settings" aria-label="Settings">
            <Icon name="settings" />
          </button>
        </div>
      </header>

      {sideOpen && <div class="side-backdrop" onClick={() => setSideOpen(false)} />}
      <aside class={`side ${sideOpen ? "open" : ""}`}>
        {sharedLibraries(settings).length > 0 && (
          <label class="library-switch">
            <span class="sr-only">Library</span>
            <select
              value={activeId(settings)}
              onChange={(e) => {
                const v = e.currentTarget.value;
                if (v === "manage") return setPanel("shared");
                setSelected(null);
                setQuery("");
                updateSettings({ ...settings, "libraries.active": v });
              }}
            >
              <option value="">My library</option>
              {sharedLibraries(settings).map((l) => <option key={l.id} value={l.id}>{l.name}</option>)}
              <option value="manage">Shared libraries…</option>
            </select>
          </label>
        )}
        <nav class="nav">
          {(
            [
              ["", "All papers", counts.all, "library"],
              ["is:starred", "Starred", counts.starred, "star"],
              ["is:recent", "Recently read", counts.recent, "clock"],
              ["is:trash", "Trash", counts.trash, "trash"],
            ] as const
          ).map(([q, label, n, icon]) =>
            q === "is:trash" && !n && query !== q ? null : (
              <button key={label} class={`tag ${query === q ? "on" : ""}`} onClick={() => pick(q)}>
                <Icon name={icon} />
                <span class="name">{label}</span>
                <span class="count">{n}</span>
              </button>
            ),
          )}
        </nav>
        <button class="tag find-tool" onClick={() => { setSideOpen(false); setPanel("palette"); }} title="Find any tool, folder, tag or paper">
          <Icon name="command" />
          <span class="name">Find a tool…</span>
          <kbd class="hide-phone">{MOD}K</kbd>
        </button>
        <ToolGroups tools={tools} />
        <h3>Folders</h3>
        {!tree.length && <p class="muted small hint">Put a paper in a folder from its details; folders can nest, like "Physics/QFT".</p>}
        <FolderList nodes={tree} query={query} onPick={pick} />
        <h3>Tags</h3>
        {tags.length === 0 && <p class="muted small hint">Tags from your papers show here.</p>}
        {tags.length > 30 && (
          <input class="tag-filter" placeholder={`Filter ${tags.length} tags`} value={tagFilter} onInput={(e) => setTagFilter(e.currentTarget.value)} />
        )}
        <div class="tag-cloud">
          {shownTags.map(([t, n]) => {
            const q = `tag:"${t}"`;
            return (
              <button key={t} class={`pill ${query === q ? "on" : ""}`} onClick={() => pick(query === q ? "" : q)}>
                {t} <span>{n}</span>
              </button>
            );
          })}
        </div>
        {shownTags.length < matchingTags.length && (
          <button class="link small more" onClick={() => setAllTags(true)}>
            Show all {matchingTags.length} tags
          </button>
        )}
        <footer class="side-foot">
          <div class="side-status">
            <Icon name="cloud" size={15} />
            <span>{where ? `${where}${seededNote}${bibNote}` : status}</span>
          </div>
          <nav class="side-links" aria-label="Help">
            <button class="link" onClick={about("start")}>Help</button>
            <button class="link" onClick={about("guide")}>Guide</button>
            <a class="link" href="../docs/" target="_blank" rel="noopener">Docs</a>
            <button class="link" onClick={about("how")}>How it works</button>
            <button class="link" onClick={about("data")}>Your data</button>
            <button class="link" onClick={about("keys")}>Shortcuts</button>
          </nav>
        </footer>
      </aside>

      <main class="list">
        <div class="list-head">
          <div class="view">
            <h1>{view}</h1>
            <span class="muted">
              {visible.length} {visible.length === 1 ? "paper" : "papers"}
            </span>
          </div>
          <div class="list-tools">
            {query === "is:trash" && visible.length > 0 && (
              <button
                class="small danger-btn"
                onClick={() => {
                  if (!confirm(`Delete ${visible.length} paper${visible.length > 1 ? "s" : ""} in the trash for good? Their PDFs stay in storage.`)) return;
                  visible.forEach((p) => library.remove(p.id));
                  setSelected(null);
                  scheduleSave();
                }}
              >
                Empty trash
              </button>
            )}
            {storage && (query === "" || /^in:"[^"]+"$/.test(query)) && (
              <button
                class="small"
                title="Keep a .bib of these papers in a GitHub repository, for Overleaf"
                onClick={() => setSyncing(query ? query.slice(4, -1) : "")}
              >
                <Icon name="sync" size={15} />
                {folderTargets(library.bibSync, query ? query.slice(4, -1) : "").length ? "Syncing .bib" : "Sync .bib"}
              </button>
            )}
            <select value={sort} aria-label="Sort" onChange={(e) => setSort(e.currentTarget.value as SortBy)}>
              <option value="added">Recently added</option>
              <option value="year">Year</option>
              <option value="title">Title</option>
              <option value="relevance">Relevance</option>
              <option value="opened">Recently read</option>
            </select>
          </div>
        </div>
        {unindexed > 0 && (
          <p class="text-note muted small">
            {indexing ? "Reading your PDFs so their text can be searched." : `${unindexed} PDF${unindexed > 1 ? "s haven't" : " hasn't"} been read for search yet.`}{" "}
            <button class="link" onClick={indexPdfs}>{indexing ? "Stop" : "Read them now"}</button>
          </p>
        )}
        {demo && query !== "is:trash" && (
          <p class="text-note muted small">
            {demos.length > 1 ? "The two example papers are" : "The example paper is"} here to try things on: read, highlight, ask.{" "}
            <button
              class="link"
              onClick={() => {
                const now = new Date().toISOString();
                demos.forEach((p) => library.update(p.id, { trashed: now }));
                if (demos.some((p) => p.id === selected)) setSelected(null);
                scheduleSave();
              }}
            >
              {demos.length > 1 ? "Remove them" : "Remove it"}
            </button>
          </p>
        )}
        <ul class="papers">
          {visible.slice(0, 500).map((p) => (
            <li key={p.id} class={p.id === selected ? "on" : ""} onClick={() => { setSelected(p.id); setResult(null); }}>
              <button
                class={`star ${p.starred ? "on" : ""}`}
                aria-label={p.starred ? "Unstar" : "Star"}
                aria-pressed={Boolean(p.starred)}
                onClick={(e) => { e.stopPropagation(); library.update(p.id, { starred: !p.starred || undefined }); scheduleSave(); }}
              >
                <Icon name="star" filled={Boolean(p.starred)} />
              </button>
              <div class="title">{p.title}</div>
              <div class="meta">
                <span>{shortAuthors(p)}</span>
                {p.year && <span>{p.year}</span>}
                {p.venue && <span class="venue">{p.venue}</span>}
              </div>
              {words.length > 0 && (() => {
                const hit = textIndex?.hit(p.id, words);
                return hit && <div class="snippet"><span class="page">p. {hit.page}</span> {hit.snippet}</div>;
              })()}
              {(p.pdf || p.markdown || p.tags.length > 0 || worst(p)) && (
                <div class="chips">
                  <HealthChip paper={p} />
                  {p.pdf && <span class="chip pdf">PDF</span>}
                  {p.markdown && <span class="chip pdf" title="A copy of the web page is saved">Page</span>}
                  {p.pdf && keptPdfs.has(p.pdf) && <span class="chip offline" title="Kept on this device for reading offline">Offline</span>}
                  {p.tags.slice(0, 4).map((t) => (
                    <span class="chip" key={t}>{t}</span>
                  ))}
                </div>
              )}
            </li>
          ))}
        </ul>
        {visible.length > 500 && <p class="muted center">Showing the first 500. Search or pick a tag to narrow it down.</p>}
        {!visible.length && storage && (
          <div class="empty">
            <Icon name={library.papers.length ? "search" : "library"} size={32} />
            <p>{library.papers.length ? "Nothing matches that search." : "Your library is empty."}</p>
            {!library.papers.length && (
              <button class="primary" onClick={() => setPanel("add")}>
                <Icon name="plus" /> Add your first paper
              </button>
            )}
          </div>
        )}
      </main>

      {(error || busy) && (
        <div class="toasts">
          {busy && <div class="toast busy">{busy}…</div>}
          {error && (
            <div class="toast error" role="alert">
              <span>{error}</span>
              <button class="icon-btn" aria-label="Dismiss" onClick={() => setError(null)}>
                <Icon name="x" size={16} />
              </button>
            </div>
          )}
        </div>
      )}

      {paper && (
        <Detail
          key={paper.id}
          paper={paper}
          library={library.papers}
          storage={storage}
          result={result}
          lastAction={lastAction ?? undefined}
          onClose={() => setSelected(null)}
          onOpenPaper={setSelected}
          onChange={(patch) => { library.update(paper.id, patch); scheduleSave(); }}
          onRemove={() => {
            if (!paper.trashed) {
              library.update(paper.id, { trashed: new Date().toISOString() });
              setSelected(null);
            } else if (confirm(`Delete "${paper.title}" for good? Its PDF stays in storage.`)) {
              library.remove(paper.id);
              setSelected(null);
            }
            scheduleSave();
          }}
          onAction={(id, fresh) => runAction(id, paper, fresh)}
          conversations={(() => {
            // Chats about copies merged into this paper count as its own.
            const ids = aliasIds(library.papers, paper.id);
            return conversations.filter((e) => ids.some((id) => e.papers.includes(id) || (Array.isArray(e.focus) && e.focus.includes(id))));
          })()}
          resultConv={resultConv}
          onHistory={(at) => openChats(at.id ? { open: at.id } : at.paperId ? { paperId: at.paperId } : {})}
          onRead={() => {
            library.update(paper.id, { opened: new Date().toISOString() });
            scheduleSave();
            setReadingPage(0);
            setReadingQuote(undefined);
            setReading(paper.id);
          }}
          onGetPdf={canFindOpenPdf(paper, pdfOptions(settings)) ? () => getPdf(paper) : undefined}
          onSavePage={storage && paper.url && isWebLink(paper.url) && !paper.doi && !paper.arxiv ? () => savePage(paper) : undefined}
          onReadPage={() => {
            library.update(paper.id, { opened: new Date().toISOString() });
            scheduleSave();
            setReadingWeb(paper.id);
          }}
          onAdd={(d) => addDrafts([d]).length > 0}
          onAttach={(files) => attachFiles(paper.id, files)}
          onRemoveAttachment={(a) => removeAttachment(paper.id, a)}
          onMakeMain={(a) => makeMainPdf(paper.id, a)}
          onCitedBy={s2Id(paper) ? () => setCitedBy(paper.id) : undefined}
          onExplore={storage && doiOf(paper) ? () => openTool("map", { paperId: paper.id }) : undefined}
          onError={setError}
          scheduleSave={scheduleSave}
          others={otherLibraries()}
          onCopyTo={(id) => copyTo(id, [paper])}
          offline={offlineStore && paper.pdf ? keptPdfs.has(paper.pdf) : undefined}
          onOffline={() => {
            if (!paper.pdf) return;
            if (keptPdfs.has(paper.pdf)) return void releaseOffline([paper.pdf]);
            keepOffline([paper]).then((m) => /space limit|could not/.test(m) && setError(m));
          }}
        />
      )}

      {reading && storage && library.papers.find((p) => p.id === reading)?.pdf && (
        <Reader
          paper={library.papers.find((p) => p.id === reading)!}
          storage={storage}
          page={readingPage}
          quote={readingQuote}
          onClose={() => setReading(null)}
          onError={setError}
          onText={(id, text) => textIndex?.add(id, text).then(() => setTextVersion((v) => v + 1))}
          onRecord={(c) => (c.kind === "explain" ? joinPaperChat(c) : record(c))}
          chat={{
            entries: conversations,
            history: historyStore,
            papers: library.papers,
            texts: textIndex?.texts ?? new Map(),
            settings,
            onRecord: record,
            onOrganize: organize,
            onChats: (at) => openChats(at),
            onOpenPaper: (id, page, quote) => openAt(id, page, quote),
          }}
        />
      )}

      {readingWeb && storage && library.papers.find((p) => p.id === readingWeb)?.markdown && (
        <PageReader paper={library.papers.find((p) => p.id === readingWeb)!} storage={storage} onClose={() => setReadingWeb(null)} onError={setError} />
      )}

      {placeOf("map") && storage && (
        <CitationMap
          key={`map-${launch.map.n}`}
          {...dockProps("map")}
          papers={library.papers}
          storage={storage}
          settings={settings}
          explore={launch.map.paperId}
          readOnly={readOnly}
          onOpen={(id, page) => { setOverReader(false); openAt(id, page); }}
          onAdd={(d) => addDrafts([d]).length > 0}
        />
      )}

      {panel === "fresh" && storage && (
        <FreshPanel
          papers={library.papers}
          storage={storage}
          settings={settings}
          hidden={Boolean(reading)}
          onOpen={openAt}
          onAdd={(d) => addDrafts([d]).length > 0}
          onClose={() => setPanel(null)}
        />
      )}

      {panel === "manuscript" && storage && (
        <ManuscriptPanel
          manuscripts={library.bibSync.filter((t) => t.tex !== undefined)}
          reports={manuscriptReports}
          papers={library.papers}
          hasToken={Boolean(syncToken())}
          defaultRepo=""
          checking={checking}
          hidden={Boolean(reading)}
          onSave={(manuscripts) => {
            library.bibSync = [...library.bibSync.filter((t) => t.tex === undefined), ...manuscripts];
            scheduleSave();
          }}
          onCheck={syncBibs}
          onSettings={() => setPanel("settings")}
          onClose={() => setPanel(null)}
        />
      )}

      {panel === "equation" && storage && (
        <EquationPanel papers={library.papers} storage={storage} hidden={Boolean(reading)} onOpen={openAt} onClose={() => setPanel(null)} />
      )}

      {placeOf("chats") && (
        <ChatsPanel
          key={`chats-${launch.chats.n}`}
          {...dockProps("chats")}
          entries={conversations}
          storage={historyStore}
          papers={library.papers}
          inView={visible}
          viewLabel={view}
          texts={textIndex?.texts ?? new Map()}
          unindexed={textIndex?.missing(library.papers).length ?? 0}
          settings={settings}
          open={launch.chats.open}
          start={launch.chats.start}
          paperId={launch.chats.paperId}
          onRecord={record}
          onOrganize={organize}
          onRemove={forget}
          onOpen={(id, page) => { setOverReader(false); openAt(id, page); }}
          onIndex={() => { if (!indexing) indexPdfs(); }}
          onAdd={(d) => addDrafts([d]).length > 0}
          pdfOf={async (p) => (p.pdf && storage ? storage.read(p.pdf).catch(() => null) : null)}
        />
      )}

      {citedBy && library.papers.find((q) => q.id === citedBy) && (
        <CitedByPanel
          paper={library.papers.find((q) => q.id === citedBy)!}
          papers={library.papers}
          settings={settings}
          hidden={Boolean(reading)}
          onAdd={(d) => addDrafts([d]).length > 0}
          onOpen={(id) => { setCitedBy(null); setSelected(id); }}
          onClose={() => setCitedBy(null)}
        />
      )}

      {panel === "writing" && (
        <WritingPanel
          papers={library.papers}
          texts={textIndex?.texts ?? new Map()}
          settings={settings}
          hidden={Boolean(reading)}
          start={writingTab}
          onOpen={openAt}
          onAdd={(d) => addDrafts([d])[0] ?? library.findDuplicate(d)}
          onClose={() => setPanel(null)}
        />
      )}

      {question && <QuestionDialog question={question} subject={paper?.title} />}
      {panel === "offline" && offlineStore && (
        <OfflinePanel
          papers={library.papers}
          inView={visible}
          view={view === "All papers" ? "your library" : `“${view}”`}
          storage={offlineStore}
          kept={keptPdfs}
          onKeep={keepOffline}
          onRelease={releaseOffline}
          onClose={() => setPanel(null)}
        />
      )}

      {panel === "obsidian" && storage && (
        <ObsidianPanel papers={library.papers} inView={visible} storage={storage} onClose={() => setPanel(null)} />
      )}

      {panel === "add" && (
        <AddPanel
          initial={captured ?? undefined}
          files={sharedFiles}
          onAddPdf={addWithPdf}
          onAddPage={addSavedPage}
          onClose={() => { setPanel(null); setCaptured(null); setSharedFiles([]); }}
          onAdd={(drafts) => {
            const added = addDrafts(drafts);
            if (added.length === 1) setSelected(added[0].id);
            return added;
          }}
          onFind={(d) => library.findDuplicate(d) ?? null}
          library={library.papers}
          onOpen={(id) => { setSelected(id); setPanel(null); setCaptured(null); setSharedFiles([]); }}
          canAdd={Boolean(storage)}
        />
      )}
      {tidying && storage && (
        <TidyPanel
          papers={library.papers}
          version={version}
          readOnly={readOnly}
          listFiles={() => listStoredFiles(storage)}
          storage={storage}
          onMerge={(keep, others, picks) => mergePapers(storage, keep, others, picks, scheduleSave)}
          onMergeAll={async (groups) => {
            const undos: Undo[] = [];
            for (const g of groups) {
              const keep = pickKeeper(g);
              undos.push(await mergePapers(storage, keep, g.filter((p) => p !== keep), {}, scheduleSave));
            }
            return async () => {
              for (const u of undos.reverse()) await u();
            };
          }}
          onDistinct={(group) => {
            const before = group.map((p) => structuredClone(p));
            for (const p of group) library.update(p.id, { distinct: [...new Set([...(p.distinct ?? []), ...group.filter((o) => o !== p).map((o) => o.id)])] });
            scheduleSave();
            return async () => {
              library.restore(before);
              scheduleSave();
            };
          }}
          onForgetFile={(p, path) => {
            library.update(p.id, {
              pdf: p.pdf === path ? undefined : p.pdf,
              html: p.html === path ? undefined : p.html,
              markdown: p.markdown === path ? undefined : p.markdown,
              attachments: p.attachments?.some((a) => a.path === path) ? p.attachments.filter((a) => a.path !== path) : p.attachments,
            });
            scheduleSave();
          }}
          onUpdate={(items) => {
            items.forEach(({ paper: p, patch }) => library.update(p.id, patch));
            scheduleSave();
          }}
          onHealth={applyHealth}
          onOpen={(id) => { setTidying(false); setSelected(id); }}
          onClose={() => setTidying(false)}
        />
      )}
      {syncing !== null && (
        <BibSyncPanel
          folder={syncing}
          count={papersInFolder(library.papers, syncing).length}
          targets={folderTargets(library.bibSync, syncing)}
          hasToken={Boolean(syncToken())}
          defaultRepo={providerId === "github" ? settings["storage.github.repo"] ?? "" : ""}
          onSave={(targets) => {
            library.bibSync = [...library.bibSync.filter((t) => !folderTargets([t], syncing).length), ...targets];
            scheduleSave();
            setSyncing(null);
          }}
          onClose={() => setSyncing(null)}
          onSettings={() => { setSyncing(null); setPanel("settings"); }}
        />
      )}
      {panel === "shared" && (
        <SharedPanel
          settings={settings}
          invite={invite}
          activeId={activeId(settings)}
          onName={(name) => updateSettings({ ...settings, "profile.name": name })}
          onSave={(next) => {
            setInvite(null);
            setSelected(null);
            updateSettings(next);
          }}
          onClose={() => { setInvite(null); setPanel(null); }}
        />
      )}
      {panel === "palette" && (
        <CommandPalette
          commands={commands}
          papers={library.papers}
          onOpenPaper={(id) => {
            setSelected(id);
            setResult(null);
          }}
          onClose={() => setPanel((p) => (p === "palette" ? null : p))}
        />
      )}
      {panel === "info" && <InfoPanel page={infoPage} onTour={() => { setPanel(null); setWelcome(true); }} onClose={() => setPanel(null)} />}
      {welcome && (
        <Welcome
          hasDemo={Boolean(demo) || demoPending}
          onOpenDemo={() => {
            closeWelcome();
            if (demo) {
              setSelected(demo.id);
              setResult(null);
            }
          }}
          onAdd={() => {
            closeWelcome();
            setPanel("add");
          }}
          onHelp={() => {
            closeWelcome();
            setInfoPage("start");
            setPanel("info");
          }}
          onClose={closeWelcome}
        />
      )}
      {panel === "settings" && <SettingsPanel settings={settings} storage={storage} onSave={updateSettings} onClose={() => setPanel(null)} />}
    </div>
  );
}

/** A heading for what the list shows. */
function viewTitle(query: string): string {
  const q = query.trim();
  const fixed: Record<string, string> = { "": "All papers", "is:starred": "Starred", "is:recent": "Recently read", "is:trash": "Trash" };
  if (q in fixed) return fixed[q];
  const folder = /^in:"([^"]+)"$/.exec(q);
  if (folder) return folder[1].split("/").join(" / ");
  const tag = /^tag:"([^"]+)"$/.exec(q);
  if (tag) return `#${tag[1]}`;
  return "Search results";
}

const THEME_KEY = "lightkone.theme";
type Theme = "" | "light" | "dark";
function applyTheme(t: Theme) {
  if (t) document.documentElement.dataset.theme = t;
  else delete document.documentElement.dataset.theme;
}
try {
  applyTheme((localStorage.getItem(THEME_KEY) as Theme) || "");
} catch {
  // follow the system
}

const THEME_EVENT = "lightkone-theme";
const currentTheme = () => (document.documentElement.dataset.theme as Theme) || "";
const nextTheme = (t: Theme): Theme => (t === "" ? "light" : t === "light" ? "dark" : "");
const THEME_NAMES = { "": "follow the system", light: "light", dark: "dark" } as const;

/** Choose the theme, remember it on this device, and tell the theme button. */
function chooseTheme(t: Theme) {
  applyTheme(t);
  try {
    localStorage.setItem(THEME_KEY, t);
  } catch {
    // fine for this visit
  }
  dispatchEvent(new Event(THEME_EVENT));
}

/** Cycles between following the system, light and dark; remembered on this device. */
function ThemeButton(props: { class?: string }) {
  const [theme, setTheme] = useState<Theme>(currentTheme);
  useEffect(() => {
    const sync = () => setTheme(currentTheme());
    addEventListener(THEME_EVENT, sync);
    return () => removeEventListener(THEME_EVENT, sync);
  }, []);
  const next = nextTheme(theme);
  const label = { "": "Theme: follows your system", light: "Theme: light", dark: "Theme: dark" }[theme];
  const darkNow = theme === "dark" || (theme === "" && matchMedia("(prefers-color-scheme: dark)").matches);
  return (
    <button class={`icon-btn ${props.class ?? ""}`} title={`${label}. Click for ${next || "system"}.`} aria-label={label} onClick={() => chooseTheme(next)}>
      <Icon name={darkNow ? "moon" : "sun"} />
      {theme === "" && <span class="auto-dot" />}
    </button>
  );
}

const MOD = typeof navigator !== "undefined" && /Mac|iPhone|iPad/.test(navigator.platform) ? "⌘" : "Ctrl ";

interface Tool {
  id: string;
  group: "Discover" | "Write" | "Organize";
  label: string;
  icon: IconName;
  hint: string;
  show?: boolean;
  run(): void;
}

const GROUPS_KEY = "lightkone.toolgroups.open";

/** The tools in the sidebar, under headings that fold; which are open is remembered on this device. */
function ToolGroups(props: { tools: Tool[] }) {
  const [open, setOpen] = useState<Set<string>>(() => {
    try {
      return new Set(JSON.parse(localStorage.getItem(GROUPS_KEY) ?? "[]"));
    } catch {
      return new Set();
    }
  });
  function toggle(g: string) {
    const next = new Set(open);
    next.has(g) ? next.delete(g) : next.add(g);
    setOpen(next);
    try {
      localStorage.setItem(GROUPS_KEY, JSON.stringify([...next]));
    } catch {
      // fine for this visit
    }
  }
  const groups = [...new Set(props.tools.map((t) => t.group))];
  return (
    <div class="tool-groups">
      {groups.map((g) => {
        const items = props.tools.filter((t) => t.group === g);
        const on = open.has(g);
        return (
          <div key={g} class="tool-group">
            <button class="group-head" aria-expanded={on} onClick={() => toggle(g)} title={on ? undefined : items.map((t) => t.label).join(", ")}>
              <span class={`twisty ${on ? "open" : ""}`}>
                <Icon name="chevron" size={14} />
              </span>
              <span class="name">{g}</span>
              {!on && <span class="peek">{items.map((t) => t.label).join(" · ")}</span>}
            </button>
            {on && (
              <nav class="nav">
                {items.map((t) => (
                  <button key={t.id} class="tag" title={t.hint} onClick={t.run}>
                    <Icon name={t.icon} />
                    <span class="name">{t.label}</span>
                  </button>
                ))}
              </nav>
            )}
          </div>
        );
      })}
    </div>
  );
}

const OPEN_KEY = "lightkone.folders.open";

/** The folder tree in the sidebar; which folders are open is remembered on this device. */
function FolderList(props: { nodes: FolderNode[]; query: string; onPick(q: string): void }) {
  const [open, setOpen] = useState<Set<string>>(() => {
    try {
      return new Set(JSON.parse(localStorage.getItem(OPEN_KEY) ?? "[]"));
    } catch {
      return new Set();
    }
  });
  function toggle(path: string) {
    const next = new Set(open);
    next.has(path) ? next.delete(path) : next.add(path);
    setOpen(next);
    try {
      localStorage.setItem(OPEN_KEY, JSON.stringify([...next]));
    } catch {
      // fine for this visit
    }
  }
  const render = (nodes: FolderNode[], depth: number) =>
    nodes.map((n) => {
      const q = `in:"${n.path}"`;
      return (
        <div key={n.path}>
          <div class="folder" style={{ paddingLeft: `${depth * 14}px` }}>
            {n.children.length ? (
              <button class={`ghost twisty ${open.has(n.path) ? "open" : ""}`} aria-label={open.has(n.path) ? "Close folder" : "Open folder"} aria-expanded={open.has(n.path)} onClick={() => toggle(n.path)}>
                <Icon name="chevron" size={14} />
              </button>
            ) : (
              <span class="twisty" />
            )}
            <button class={`tag ${props.query === q ? "on" : ""}`} onClick={() => props.onPick(props.query === q ? "" : q)}>
              <Icon name="folder" />
              <span class="name">{n.name}</span>
              <span class="count">{n.count}</span>
            </button>
          </div>
          {open.has(n.path) && render(n.children, depth + 1)}
        </div>
      );
    });
  return <>{render(props.nodes, 0)}</>;
}

function Detail(props: {
  paper: Paper;
  library: Paper[];
  storage: StorageAdapter | null;
  result: ActionResult | null;
  lastAction?: string;
  onClose(): void;
  onOpenPaper(id: string): void;
  onChange(patch: Partial<Paper>): void;
  onRemove(): void;
  onAction(id: string, fresh?: boolean): void;
  onRead(): void;
  onGetPdf?(): void;
  onAttach(files: { bytes: Uint8Array; name: string; type?: string; from?: string }[]): Promise<void>;
  onRemoveAttachment(a: Attachment): void;
  onMakeMain(a: Attachment): void;
  /** Save a copy of the paper's web page; undefined when it has none to save. */
  onSavePage?(): void;
  onReadPage(): void;
  onAdd(d: PaperDraft): boolean;
  /** Show the sentences in later papers that cite it; undefined when it has no DOI or arXiv id. */
  onCitedBy?(): void;
  onExplore?(): void;
  onError(msg: string): void;
  scheduleSave(): void;
  /** Other libraries this paper can be copied to. */
  others: { id: string; name: string }[];
  onCopyTo(libraryId: string): void;
  /** Whether the PDF is kept on this device; undefined when that can't be chosen. */
  offline?: boolean;
  onOffline(): void;
  /** Conversations with Claude about or citing this paper. */
  conversations: Entry[];
  /** The chat the result above was kept as. */
  resultConv: string | null;
  onHistory(at: { id?: string; paperId?: string }): void;
}) {
  const { paper: p, storage } = props;
  const math = useMath();
  // Folders include their parents (Physics for Physics/QFT), so a new subfolder can be picked by its path.
  const live = props.library.filter((q) => !q.trashed);
  const knownFolders = [...new Set([...byUse(live.map((q) => q.folders ?? [])), ...allFolders(live)])];
  const knownTags = byUse(live.map((q) => q.tags));
  const [notes, setNotes] = useState(p.notes ?? "");
  const [addedTitles, setAddedTitles] = useState<Set<string>>(new Set());
  const [showAllAuthors, setShowAllAuthors] = useState(false);

  async function attachPdf(file: File) {
    if (!storage) return;
    try {
      // A replaced PDF keeps its place; a new one is filed the way Paperpile files it.
      const where = p.pdf ? { pdf: p.pdf, file: p.file } : pdfLocation(p, props.library);
      await storage.write(where.pdf, new Uint8Array(await file.arrayBuffer()), "application/pdf");
      props.onChange(where);
    } catch (e) {
      props.onError(`Could not store the PDF: ${(e as Error).message}`);
    }
  }

  const links: [string, string][] = [];
  if (p.arxiv) links.push(["arXiv", `https://arxiv.org/abs/${p.arxiv}`]);
  if (p.doi) links.push(["DOI", `https://doi.org/${p.doi}`]);
  if (p.url && !p.url.includes("arxiv.org") && !p.url.includes("doi.org")) links.push(["Link", p.url]);
  if (p.file) {
    const name = p.file.split("/").pop()!.replace(/\.pdf$/i, "");
    links.push(["Find PDF in Google Drive", `https://drive.google.com/drive/search?q=${encodeURIComponent(name)}`]);
  }
  const available = actions().filter((a) => !a.available || a.available(p));
  const actionIcon = (plugin: string): IconName | null => ({ claude: "sparkle", dullaby: "moon", related: "link", ereader: "book" } as Record<string, IconName>)[plugin] ?? null;
  const [copied, setCopied] = useState<string | null>(null);
  function copy(what: string, text: string) {
    navigator.clipboard?.writeText(text).then(() => {
      setCopied(what);
      setTimeout(() => setCopied(null), 1500);
    });
  }

  return (
    <section class="detail" aria-label="Paper details">
      <div class="detail-bar">
        <button class="icon-btn" onClick={props.onClose} aria-label="Close" title="Close (Esc)">
          <Icon name="back" class="phone-only" />
          <Icon name="x" class="hide-phone" />
        </button>
        <span class="spacer" />
        <CiteMenu paper={p} />
        <button class="icon-btn" title="Copy BibTeX" aria-label="Copy BibTeX" onClick={() => copy("bibtex", paperToBibtex(p))}>
          <Icon name={copied === "bibtex" ? "check" : "copy"} />
        </button>
        <button class={`icon-btn star ${p.starred ? "on" : ""}`} aria-label={p.starred ? "Unstar" : "Star"} aria-pressed={Boolean(p.starred)} onClick={() => props.onChange({ starred: !p.starred || undefined })}>
          <Icon name="star" filled={Boolean(p.starred)} />
        </button>
      </div>
      <div class="detail-body">
        {p.trashed && (() => {
          const into = p.mergedInto ? props.library.find((q) => q.id === p.mergedInto) : undefined;
          return into ? (
            <p class="notice">
              Merged into “{into.title}”{into.trashed ? ", which is in the trash too" : ""}.{" "}
              <button class="link" onClick={() => props.onOpenPaper(into.id)}>Open it</button>
              {" · "}
              <button class="link" title="Bring this copy back as a paper of its own" onClick={() => props.onChange({ trashed: undefined, mergedInto: undefined, distinct: [...new Set([...(p.distinct ?? []), into.id])] })}>
                Take it back out
              </button>
            </p>
          ) : (
            <p class="notice">
              In the trash. <button class="link" onClick={() => props.onChange({ trashed: undefined, mergedInto: undefined })}>Restore</button>
            </p>
          );
        })()}
        <HealthNotices paper={p} />
        <p class="eyebrow">{[p.venue, p.year].filter(Boolean).join(" · ") || p.type}{p.by ? ` · added by ${p.by}` : ""}</p>
        <h2>{p.title}</h2>
        <p class="authors">
          {showAllAuthors || p.authors.length <= 12 ? p.authors.join("; ") : `${p.authors.slice(0, 10).join("; ")}; `}
          {!showAllAuthors && p.authors.length > 12 && (
            <button class="link" onClick={() => setShowAllAuthors(true)}>and {p.authors.length - 10} more</button>
          )}
        </p>
        <button class="cite-key" title="Copy citation key" onClick={() => copy("key", p.key)}>
          <span class="mono">{p.key}</span>
          <Icon name={copied === "key" ? "check" : "copy"} size={14} />
        </button>

        <div class="actions">
          {p.pdf && (
            <button class="primary" onClick={props.onRead}>
              <Icon name="book" /> Read
            </button>
          )}
          {!p.pdf && props.onGetPdf && (
            <button class="primary" onClick={props.onGetPdf}>
              <Icon name="download" /> Get free PDF
            </button>
          )}
          {p.markdown && (
            <button class={p.pdf ? "" : "primary"} onClick={props.onReadPage}>
              <Icon name="book" /> {p.pdf ? "Read saved page" : "Read"}
            </button>
          )}
          {!p.markdown && props.onSavePage && (
            <button class={p.pdf ? "" : "primary"} onClick={props.onSavePage} title="Keep a copy of the page: its HTML, and its text as Markdown to read here">
              <Icon name="download" /> Save page
            </button>
          )}
          {props.others.length > 0 && (
            <select
              class="copy-to"
              value=""
              aria-label="Copy to another library"
              onChange={(e) => {
                const v = e.currentTarget.value;
                e.currentTarget.value = "";
                if (v !== "-") props.onCopyTo(v);
              }}
            >
              <option value="-">Copy to…</option>
              {props.others.map((l) => <option key={l.id} value={l.id}>{l.name}</option>)}
            </select>
          )}
          {props.onCitedBy && (
            <button onClick={props.onCitedBy} title="The sentences in later papers that cite this one, from Semantic Scholar">
              <Icon name="chat" /> How others cite this
            </button>
          )}
          {props.onExplore && (
            <button onClick={props.onExplore} title="Walk out from this paper through the citation network: what cites it, what it cites, what shares its references">
              <Icon name="link" /> Branch out from this
            </button>
          )}
          {available.map((a) => {
            const icon = actionIcon(a.plugin);
            return (
              <button key={`${a.plugin}.${a.id}`} onClick={() => props.onAction(`${a.plugin}.${a.id}`)}>
                {icon && <Icon name={icon} />} {a.label}
              </button>
            );
          })}
        </div>

        <div class="links">
          {links.map(([label, href]) => (
            <a key={label} class="pill" href={href} target="_blank" rel="noopener">
              <Icon name="link" size={14} /> {label}
            </a>
          ))}
          {p.pdf && props.offline !== undefined && (
            <button class={`pill ${props.offline ? "on" : ""}`} aria-pressed={props.offline} onClick={props.onOffline} title={props.offline ? "Kept on this device; press to remove it from here" : "Keep this PDF on this device, to read with no network"}>
              <Icon name={props.offline ? "check" : "download"} size={14} /> {props.offline ? "Kept offline" : "Keep offline"}
            </button>
          )}
          {p.pdf && (
            <label class="pill file">
              <Icon name="upload" size={14} /> Replace PDF
              <input type="file" accept="application/pdf" onChange={(e) => e.currentTarget.files?.[0] && attachPdf(e.currentTarget.files[0])} />
            </label>
          )}
        </div>

        {storage && <PaperFiles paper={p} storage={storage} onAttach={props.onAttach} onRemove={props.onRemoveAttachment} onMakeMain={props.onMakeMain} onError={props.onError} />}

        {props.result && props.result.kind === "text" && (
          <div class="result">
            <h3><Icon name="sparkle" size={14} /> {props.result.title}</h3>
            <div class="prose" dangerouslySetInnerHTML={{ __html: renderMarkdown(props.result.text, math) }} />
            <div class="row">
              {props.resultConv && (
                <button class="pill" onClick={() => props.onHistory({ id: props.resultConv! })}>
                  <Icon name="chat" size={14} /> Follow up in Chats
                </button>
              )}
              {props.result.saved && <span class="muted small" title="Shown from your library; Claude was not asked again">{savedLabel(props.result.saved).replace(/^s/, "S")}</span>}
              {props.result.again && props.lastAction && (
                <button class="pill" onClick={() => props.onAction(props.lastAction!, true)}>
                  <Icon name="sparkle" size={14} /> {props.result.again}
                </button>
              )}
            </div>
          </div>
        )}
        {props.conversations.length > 0 && (
          <div class="paper-history">
            <h3><Icon name="chat" size={14} /> Chats about this paper</h3>
            <ul>
              {props.conversations.slice(0, 5).map((e) => (
                <li key={e.id}>
                  <a href="#" onClick={(ev) => { ev.preventDefault(); props.onHistory({ id: e.id }); }}>{titleOf(e)}</a>
                  <span class="muted small"> · {KINDS[e.kind]}, {dayLabel(e.updated)}</span>
                </li>
              ))}
            </ul>
            {props.conversations.length > 5 && (
              <button class="link small" onClick={() => props.onHistory({ paperId: p.id })}>All {props.conversations.length} chats</button>
            )}
          </div>
        )}
        {props.result && props.result.kind === "papers" && (
          <div class="result">
            <h3><Icon name="link" size={14} /> Related papers</h3>
            {!props.result.papers.length && <p class="muted">Nothing found for this one.</p>}
            <ul class="related">
              {props.result.papers.map((d) => (
                <li key={d.title}>
                  <div class="title">{d.title}</div>
                  <div class="meta">{shortAuthors(d)}{d.year ? ` · ${d.year}` : ""}</div>
                  <button
                    class="small"
                    disabled={addedTitles.has(d.title)}
                    onClick={() => {
                      props.onAdd(d);
                      setAddedTitles(new Set([...addedTitles, d.title]));
                    }}
                  >
                    {addedTitles.has(d.title) ? "In library" : "Add"}
                  </button>
                </li>
              ))}
            </ul>
          </div>
        )}

        {p.abstract && (
          <section class="block">
            <h3>Abstract</h3>
            <div class="abstract" dangerouslySetInnerHTML={{ __html: renderMarkdown(p.abstract, math) }} />
          </section>
        )}

        <section class="block">
          <h3>Folders</h3>
          <ChipPicker
            label="Folders"
            icon="folder"
            values={p.folders ?? []}
            known={knownFolders}
            placeholder="Add to a folder, e.g. Physics/QFT"
            clean={cleanFolder}
            onChange={(folders) => props.onChange({ folders })}
          />
        </section>

        <section class="block">
          <h3>Tags</h3>
          <ChipPicker
            label="Tags"
            values={p.tags}
            known={knownTags}
            placeholder="Add a tag"
            clean={(t) => t.trim().replace(/\s+/g, " ") || null}
            onChange={(tags) => props.onChange({ tags })}
          />
        </section>
        <section class="block">
          <h3>Notes</h3>
          <textarea rows={5} value={notes} placeholder="Your notes on this paper" onInput={(e) => setNotes(e.currentTarget.value)} onBlur={() => notes !== (p.notes ?? "") && props.onChange({ notes })} />
        </section>

        <p class="remove">
          <button class="link danger" onClick={props.onRemove}>
            <Icon name="trash" size={15} /> {p.trashed ? "Delete for good" : "Move to trash"}
          </button>
        </p>
      </div>
    </section>
  );
}

function TidyPanel(props: {
  papers: Paper[];
  version: number;
  readOnly: boolean;
  listFiles(): Promise<Set<string> | null>;
  onMerge(keep: Paper, others: Paper[], picks: Picks): Promise<Undo>;
  onMergeAll(groups: Paper[][]): Promise<Undo>;
  onDistinct(group: Paper[]): Undo;
  onForgetFile(paper: Paper, path: string): void;
  onUpdate(items: Published[]): void;
  onHealth(found: Map<string, Health>): void;
  onOpen(paperId: string): void;
  onClose(): void;
  /** Library health's saved results, kept in the library's storage. */
  storage: StorageAdapter;
}) {
  const preprints = props.papers.filter((p) => !p.trashed && p.arxiv && (!p.doi || /^10\.48550\//i.test(p.doi))).length;
  const [progress, setProgress] = useState<[number, number] | null>(null);
  const [published, setPublished] = useState<Published[] | null>(null);
  const [checkedAt, setCheckedAt] = useState<{ at: string; checked: number } | null>(null);
  const [savedScan, setSavedScan] = useState<SavedScan | null | undefined>(undefined);
  const [error, setError] = useState<string | null>(null);
  const [updated, setUpdated] = useState(0);

  // The last scan and published-versions check, as saved with the library.
  useEffect(() => {
    loadHealth(props.storage).then((h) => {
      setSavedScan(h.scan ?? null);
      if (h.published) {
        setCheckedAt({ at: h.published.at, checked: h.published.checked });
        setPublished((now) => now ?? publishedFromSaved(h.published!, props.papers));
      }
    });
  }, []);
  const keep = (part: Parameters<typeof saveHealth>[1]) => {
    if (!props.readOnly) saveHealth(props.storage, part).catch(() => {});
  };

  function update(items: Published[]) {
    props.onUpdate(items);
    setUpdated(updated + items.length);
    const left = published!.filter((x) => !items.includes(x));
    setPublished(left);
    if (checkedAt) keep({ published: publishedToSaved(left, checkedAt.checked, checkedAt.at) });
  }

  async function check() {
    setError(null);
    setUpdated(0);
    setProgress([0, preprints]);
    try {
      const found = await findPublished(props.papers, crossref, (d, n) => setProgress([d, n]));
      const saved = publishedToSaved(found, preprints);
      setPublished(found);
      setCheckedAt({ at: saved.at, checked: saved.checked });
      keep({ published: saved });
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setProgress(null);
    }
  }

  return (
    <div class="overlay" onClick={(e) => e.target === e.currentTarget && props.onClose()}>
      <div class="panel wide tidy-panel">
        <div class="ask-head panel-head">
          <h2>Library health</h2>
          <button class="icon-btn" onClick={props.onClose} aria-label="Close" title="Close">
            <Icon name="x" />
          </button>
        </div>

        <h3>Entries</h3>
        <LibraryScan
          papers={props.papers}
          version={props.version}
          readOnly={props.readOnly}
          listFiles={props.listFiles}
          onMerge={props.onMerge}
          onMergeAll={props.onMergeAll}
          onDistinct={props.onDistinct}
          onForgetFile={props.onForgetFile}
          onOpen={props.onOpen}
          saved={savedScan}
          onSaved={(scan) => keep({ scan })}
        />

        <h3>Published versions</h3>
        <p class="muted small">
          {preprints
            ? `${preprints} arXiv preprint${preprints > 1 ? "s" : ""} without a journal DOI. Lightkone can look up which have been published (arXiv and Semantic Scholar, then Crossref) and add the journal, DOI, volume and pages. Citation keys stay the same.`
            : published ? "" : "No arXiv preprints without a journal DOI."}
          {checkedAt && ` Last checked ${fmtWhen(checkedAt.at)} (${checkedAt.checked} preprint${checkedAt.checked === 1 ? "" : "s"}).`}
        </p>
        {preprints > 0 && (
          <button class={published ? "" : "primary"} disabled={!!progress} onClick={check}>
            {progress ? `Checking ${progress[0]} of ${progress[1]}…` : `Check ${preprints} preprint${preprints > 1 ? "s" : ""}${published ? " again" : ""}`}
          </button>
        )}
        {error && <p class="message">{error}</p>}
        {published && (
          <>
            {updated > 0 && <p class="message">Updated {updated} paper{updated > 1 ? "s" : ""} to the published version.</p>}
            {published.length > 0 && <p>{published.length} published:</p>}
            {!published.length && !updated && <p>None of them has a published version yet.</p>}
            {published.length > 0 && (
              <>
                <button class="primary" onClick={() => update(published)}>Update all {published.length}</button>
                <ul class="dupes">
                  {published.map((x) => (
                    <li key={x.paper.id}>
                      <div>
                        <span class="title">{x.paper.title}</span>
                        <span class="meta"> → {[x.patch.venue, x.patch.year, x.patch.doi].filter(Boolean).join(" · ")}</span>
                      </div>
                      <button class="small" onClick={() => update([x])}>Update</button>
                    </li>
                  ))}
                </ul>
              </>
            )}
          </>
        )}

        <PaperHealth papers={props.papers} onHealth={props.onHealth} onOpen={props.onOpen} />

        <div class="row">
          <button class="ghost" onClick={props.onClose}>Close</button>
        </div>
      </div>
    </div>
  );
}

const fmtWhen = (iso: string) => new Date(iso).toLocaleString(undefined, { year: "numeric", month: "short", day: "numeric", hour: "2-digit", minute: "2-digit" });
const fmtDate = (d?: string) => (d ? new Date(`${d.slice(0, 10)}T12:00:00Z`).toLocaleDateString(undefined, { year: "numeric", month: "short", day: "numeric" }) : "");

/** The most serious notice on a paper, as a chip in the list. Addenda are left to the details. */
function HealthChip(props: { paper: Paper }) {
  const w = worst(props.paper);
  if (!w || w.kind === "addendum") return null;
  return <span class={`chip health ${w.kind}`} title={`${w.label}${w.date ? `, ${fmtDate(w.date)}` : ""}`}>{HEALTH_LABEL[w.kind]}</span>;
}

function noticeSource(n: Notice): string {
  const names: Record<string, string> = { publisher: "the publisher", "retraction-watch": "Retraction Watch", arxiv: "arXiv" };
  return (n.source ?? "").split(", ").filter(Boolean).map((s) => names[s] ?? s).join(" and ");
}

/** Retractions, corrections and withdrawals, at the top of a paper's details. */
function HealthNotices(props: { paper: Paper }) {
  const notices = props.paper.health?.notices ?? [];
  if (!notices.length) return null;
  return (
    <div class="health-notices">
      {notices.map((n) => (
        <p key={`${n.kind}${n.doi ?? n.reason}`} class={`health-notice ${n.kind}`}>
          <strong>{HEALTH_LABEL[n.kind]}</strong>
          {n.date && ` ${fmtDate(n.date)}`}
          {n.doi && (
            <>
              {" · "}
              <a href={`https://doi.org/${n.doi}`} target="_blank" rel="noopener">{n.label === HEALTH_LABEL[n.kind] ? "the notice" : n.label.toLowerCase()}</a>
            </>
          )}
          {n.of && <span class="muted"> · for the published version, {n.of}</span>}
          {n.source && <span class="muted"> · reported by {noticeSource(n)}</span>}
          {n.reason && <span class="health-reason">{n.reason}</span>}
        </p>
      ))}
    </div>
  );
}

/** Tidy up's paper health: what was found, and a check of the whole library now. */
function PaperHealth(props: { papers: Paper[]; onHealth(found: Map<string, Health>): void; onOpen(id: string): void }) {
  const live = props.papers.filter((p) => !p.trashed);
  const toCheck = live.filter(checkable);
  const flagged = live.filter((p) => worst(p) && worst(p)!.kind !== "addendum").sort((a, b) => SEVERITY.indexOf(worst(a)!.kind) - SEVERITY.indexOf(worst(b)!.kind));
  const checked = live.map((p) => p.health?.checked).filter(Boolean).sort().at(-1);
  const [progress, setProgress] = useState<[number, number] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [done, setDone] = useState<number | null>(null);

  async function check() {
    setError(null);
    setDone(null);
    setProgress([0, toCheck.length]);
    try {
      const found = await checkHealth(toCheck, { onProgress: (d, n) => setProgress([d, n]) });
      props.onHealth(found);
      setDone(found.size);
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setProgress(null);
    }
  }

  return (
    <>
      <h3>Paper health</h3>
      <p class="muted small">
        Retractions, corrections, expressions of concern and arXiv withdrawals, from Crossref (publishers and the Retraction Watch database) and arXiv.
        {checked ? ` Last checked ${fmtDate(checked)}.` : ""}
      </p>
      {toCheck.length > 0 && (
        <button class="primary" disabled={!!progress} onClick={check}>
          {progress ? `Checking ${progress[0]} of ${progress[1]}…` : `Check ${toCheck.length} paper${toCheck.length > 1 ? "s" : ""} now`}
        </button>
      )}
      {error && <p class="message">{error}</p>}
      {done !== null && <p class="message">Checked {done} paper{done === 1 ? "" : "s"}{flagged.length ? "" : "; nothing found"}.</p>}
      {flagged.length > 0 && (
        <ul class="dupes">
          {flagged.map((p) => (
            <li key={p.id}>
              <div>
                <span class="title">{p.title}</span>
                <span class="meta"> {shortAuthors(p)}{p.year ? ` ${p.year}` : ""} · <HealthChip paper={p} />{worst(p)!.date ? ` ${fmtDate(worst(p)!.date)}` : ""}</span>
              </div>
              <button class="small" onClick={() => props.onOpen(p.id)}>Open</button>
            </li>
          ))}
        </ul>
      )}
    </>
  );
}

function BibSyncPanel(props: {
  folder: string;
  count: number;
  targets: BibTarget[];
  hasToken: boolean;
  defaultRepo: string;
  onSave(targets: BibTarget[]): void;
  onClose(): void;
  onSettings(): void;
}) {
  const t = props.targets[0];
  const [repo, setRepo] = useState(t?.repo ?? props.defaultRepo);
  const [path, setPath] = useState(t?.path ?? defaultBibPath(props.folder));
  const [branch, setBranch] = useState(t?.branch ?? "");
  const valid = /^[\w.-]+\/[\w.-]+$/.test(repo.trim()) && /\.bib$/i.test(path.trim());
  const name = props.folder || "your whole library";

  return (
    <div class="overlay" onClick={(e) => e.target === e.currentTarget && props.onClose()}>
      <form
        class="panel"
        onSubmit={(e) => {
          e.preventDefault();
          if (valid) props.onSave([{ folder: props.folder, repo: repo.trim(), path: path.trim().replace(/^\/+/, ""), ...(branch.trim() ? { branch: branch.trim() } : {}) }]);
        }}
      >
        <h2>Sync .bib</h2>
        <p class="muted">
          Keep the {props.count} papers in <strong>{name}</strong> as a .bib file in a GitHub repository. It is rewritten whenever they change, so
          Overleaf (Menu → GitHub) or your paper's own repository always has current references. Citation keys never change.
        </p>
        {!props.hasToken && (
          <p class="message">
            First add a GitHub token under <button type="button" class="link" onClick={props.onSettings}>Settings → BibTeX sync to GitHub</button>.
          </p>
        )}
        <label class="field">
          <span>Repository</span>
          <input value={repo} placeholder="owner/name" onInput={(e) => setRepo(e.currentTarget.value)} />
        </label>
        <label class="field">
          <span>File</span>
          <input value={path} placeholder="references.bib" onInput={(e) => setPath(e.currentTarget.value)} />
        </label>
        <label class="field">
          <span>Branch (optional)</span>
          <input value={branch} placeholder="main" onInput={(e) => setBranch(e.currentTarget.value)} />
        </label>
        <div class="row">
          <button class="primary" type="submit" disabled={!valid}>{t ? "Save and sync" : "Start syncing"}</button>
          {t && <button type="button" class="link danger" onClick={() => props.onSave([])}>Stop syncing</button>}
          <button type="button" class="ghost" onClick={props.onClose}>Cancel</button>
        </div>
      </form>
    </div>
  );
}

/** Open a stored file: a PDF or image in a new tab, anything else saved to the device under its own name. */
async function openStored(storage: StorageAdapter, path: string, name: string, type: string, onError: (m: string) => void) {
  const viewable = /^(application\/pdf|image\/|text\/plain|video\/|audio\/)/.test(type);
  const tab = viewable ? window.open("", "_blank") : null;
  const bytes = await storage.read(path).catch(() => null);
  if (!bytes) {
    tab?.close();
    return onError(`${name} is missing from storage.`);
  }
  const url = URL.createObjectURL(new Blob([bytes as Uint8Array<ArrayBuffer>], { type }));
  if (tab) tab.location.href = url;
  else {
    const a = document.createElement("a");
    a.href = url;
    a.download = name;
    a.click();
  }
  setTimeout(() => URL.revokeObjectURL(url), 60_000);
}

/**
 * The files kept with a paper: its PDF and anything else (more PDFs, a supplement,
 * data, slides), from the device or from a link.
 */
function PaperFiles(props: {
  paper: Paper;
  storage: StorageAdapter;
  onAttach(files: { bytes: Uint8Array; name: string; type?: string; from?: string }[]): Promise<void>;
  onRemove(a: Attachment): void;
  onMakeMain(a: Attachment): void;
  onError(m: string): void;
}) {
  const { paper: p, storage } = props;
  const [linking, setLinking] = useState(false);
  const [link, setLink] = useState("");
  const [busy, setBusy] = useState<string | null>(null);
  const [note, setNote] = useState<string | null>(null);
  const files = p.attachments ?? [];

  async function fromDevice(list: File[]) {
    setBusy(list.length > 1 ? `Adding ${list.length} files…` : `Adding ${list[0].name}…`);
    setNote(null);
    try {
      await props.onAttach(await Promise.all(list.map(async (f) => ({ bytes: new Uint8Array(await f.arrayBuffer()), name: f.name, type: f.type }))));
      setNote(list.length > 1 ? `Added ${list.length} files.` : `Added ${list[0].name}.`);
    } catch (e) {
      props.onError(`Could not store the file: ${(e as Error).message}`);
    } finally {
      setBusy(null);
    }
  }

  async function fromLink(e: Event) {
    e.preventDefault();
    const url = link.trim();
    if (!/^https?:\/\//i.test(url)) return setNote("Paste a link that starts with https://");
    setBusy(`Downloading from ${new URL(url).hostname}…`);
    setNote(null);
    try {
      // A page that names its PDF (a publisher's article page, say) brings that PDF; any other file comes as it is.
      let f = await fetchFile(url);
      if (/html|xml/.test(f.type)) f = await fetchPdf(url);
      await props.onAttach([{ bytes: f.bytes, name: f.name, type: f.type, from: url }]);
      setNote(`Added ${f.name} (${sizeLabel(f.bytes.length)}).`);
      setLink("");
      setLinking(false);
    } catch (err) {
      setNote((err as Error).message);
    } finally {
      setBusy(null);
    }
  }

  return (
    <div class="paper-files">
      <h3 class="eyebrow-h">Files{files.length + (p.pdf ? 1 : 0) > 0 ? ` · ${files.length + (p.pdf ? 1 : 0)}` : ""}</h3>
      {(p.pdf || files.length > 0) && (
        <ul class="file-list">
          {p.pdf && (
            <li>
              <button class="file-name" onClick={() => openStored(storage, p.pdf!, p.pdf!.split("/").pop()!, "application/pdf", props.onError)}>
                <Icon name="file" size={16} /> <span>{p.pdf.split("/").pop()}</span>
              </button>
              <span class="file-meta">PDF · opens in Read</span>
            </li>
          )}
          {files.map((a) => (
            <li key={a.path}>
              <button class="file-name" title={a.from ? `From ${a.from}` : undefined} onClick={() => openStored(storage, a.path, a.name, a.type ?? typeOf(a.name), props.onError)}>
                <Icon name="file" size={16} /> <span>{a.name}</span>
              </button>
              <span class="file-meta">
                {[(a.type ?? typeOf(a.name)) === "application/pdf" ? "PDF" : a.name.includes(".") ? a.name.split(".").pop()!.toUpperCase() : "File", sizeLabel(a.size)].filter(Boolean).join(" · ")}
                {(a.type ?? typeOf(a.name)) === "application/pdf" && (
                  <button class="link" onClick={() => props.onMakeMain(a)} title="Make this the PDF that Read opens">Read this one</button>
                )}
                <button class="link danger" onClick={() => confirmRemove(a)}>Remove</button>
              </span>
            </li>
          ))}
        </ul>
      )}
      <div class="links">
        <label class="pill file">
          <Icon name="upload" size={14} /> {p.pdf || files.length ? "Add files" : "Attach PDF or files"}
          <input type="file" multiple onChange={(e) => { const fs = [...(e.currentTarget.files ?? [])]; e.currentTarget.value = ""; fs.length && fromDevice(fs); }} />
        </label>
        <button class={`pill ${linking ? "on" : ""}`} aria-expanded={linking} onClick={() => setLinking(!linking)}>
          <Icon name="link" size={14} /> Add from link
        </button>
      </div>
      {linking && (
        <form class="file-link" onSubmit={fromLink}>
          <input type="url" inputMode="url" value={link} autoFocus placeholder="https://… a PDF, a supplement, or the paper's page" onInput={(e) => setLink(e.currentTarget.value)} />
          <button class="primary" type="submit" disabled={Boolean(busy)}>Add</button>
        </form>
      )}
      {busy && <p class="muted small file-note"><span class="spinner" aria-hidden="true" /> {busy}</p>}
      {note && !busy && <p class="muted small file-note">{note}</p>}
    </div>
  );

  function confirmRemove(a: Attachment) {
    if (window.confirm(`Remove ${a.name} from this paper?`)) props.onRemove(a);
  }
}

type Outcome = "added" | "attached" | "had";

/** What adding came to: a sentence or two, the papers it touched (to open), and whether anything went wrong. */
interface AddResult {
  text: string;
  papers: Paper[];
  tone: "good" | "warn" | "bad";
}

const plural = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;

function AddPanel(props: {
  initial?: string;
  files?: File[];
  onClose(): void;
  onAdd(d: PaperDraft[]): Paper[];
  onAddPdf(d: PaperDraft, bytes: Uint8Array): Promise<{ outcome: Outcome; paper: Paper }>;
  onAddPage(page: FetchedPage): Promise<{ outcome: Outcome; paper: Paper }>;
  /** The paper already in the library that this draft is. */
  onFind(d: PaperDraft): Paper | null;
  onOpen(id: string): void;
  /** The library as it is now, so a paper shows the PDF that arrived after it was added. */
  library: Paper[];
  canAdd: boolean;
}) {
  const [text, setText] = useState(props.initial ?? "");
  const [result, setResult] = useState<AddResult | null>(null);
  const [progress, setProgress] = useState<string | null>(null);
  const [working, setWorking] = useState(false);
  const top = useRef<HTMLDivElement>(null);
  const shared = Boolean(props.initial || props.files?.length);

  // Something shared to Lightkone is looked up straight away.
  useEffect(() => {
    if (props.initial && props.canAdd) add(props.initial);
  }, [props.initial, props.canAdd]);
  // So are PDFs shared to the app or dropped on it.
  useEffect(() => {
    if (props.files?.length && props.canAdd) addPdfs(props.files);
  }, [props.files, props.canAdd]);
  // The outcome is at the top of the sheet; bring it into view on a small screen.
  useEffect(() => {
    if (result || progress) top.current?.scrollIntoView({ block: "nearest", behavior: "smooth" });
  }, [result, progress]);

  function finish(lines: (string | false | 0 | undefined)[], papers: Paper[], problems: boolean) {
    const said = lines.filter(Boolean).join(" ");
    const unique = [...new Map(papers.map((p) => [p.id, p])).values()];
    setResult({ text: said || "Nothing new to add.", papers: unique, tone: problems ? (unique.length ? "warn" : "bad") : "good" });
  }

  /**
   * Each PDF becomes a paper: found from the DOI or arXiv id it prints, else by Claude, else under its own title.
   * A page saved from the browser (.html or .mhtml) is added as a saved web page.
   */
  async function readFiles(files: File[], papers: Paper[]) {
    const { pdfFirstPages } = await import("./reader/view");
    const counts = { added: 0, attached: 0, had: 0 };
    const saved = { added: 0, attached: 0, had: 0 };
    const failed: string[] = [];
    for (const [i, file] of files.entries()) {
      if (files.length > 1) setProgress(`Reading ${i + 1} of ${files.length}: ${file.name}`);
      try {
        // Shared files can come with a wrong type, so the first bytes decide.
        if (isPageFile(file) && (await file.slice(0, 5).text()) !== "%PDF-") {
          const r = await props.onAddPage(await pageFromFile(file));
          saved[r.outcome]++;
          papers.push(r.paper);
          continue;
        }
        const bytes = new Uint8Array(await file.arrayBuffer());
        const { pages, title } = await pdfFirstPages(bytes);
        const id = identifierIn(pages);
        const finder = (s: string) => lookups().find((l) => l.matches(s));
        let draft: PaperDraft | null = null;
        if (id) draft = await finder(id)?.resolve(id).catch(() => null) ?? null;
        // Claude reads the first page when there is no identifier on it (with a key set).
        const firstPage = pages[0]?.slice(0, 3000).trim();
        if (!draft && firstPage && lookups().some((l) => l.id === "claude-find")) {
          draft = await lookups().find((l) => l.id === "claude-find")!.resolve(`The first page of a paper's PDF:\n${firstPage}`).catch(() => null);
        }
        draft ??= { type: "article", title: fallbackTitle(title, file.name), authors: [], fields: {} };
        const r = await props.onAddPdf(draft, bytes);
        counts[r.outcome]++;
        papers.push(r.paper);
      } catch (err) {
        failed.push(`${file.name} (${(err as Error).message})`);
      }
    }
    return {
      lines: [
        counts.added && `Added ${plural(counts.added, "paper")} with ${counts.added > 1 ? "their PDFs" : "its PDF"}.`,
        counts.attached && `Attached ${plural(counts.attached, "PDF")} to ${counts.attached > 1 ? "papers" : "a paper"} already in your library.`,
        counts.had && `${counts.had > 1 ? `${counts.had} were` : "It was"} already in your library with a PDF, left unchanged.`,
        saved.added && `Added ${plural(saved.added, "saved page")}.`,
        saved.attached && `Kept a copy of ${plural(saved.attached, "page")} already in your library.`,
        saved.had && `${plural(saved.had, "page")} already saved, left unchanged.`,
        failed.length > 0 && `Couldn't read: ${failed.join(", ")}`,
      ],
      failed: failed.length > 0,
    };
  }

  async function addPdfs(files: File[]) {
    setWorking(true);
    setResult(null);
    setProgress(files.length > 1 ? `Reading ${files.length} files…` : `Reading ${files[0].name}…`);
    const papers: Paper[] = [];
    const r = await readFiles(files, papers);
    finish(r.lines, papers, r.failed);
    setProgress(null);
    setWorking(false);
  }

  function submit(e: Event) {
    e.preventDefault();
    add(text);
  }

  async function add(raw: string) {
    const input = raw.trim();
    if (!input) return;
    setWorking(true);
    setResult(null);
    setProgress(shared ? "Adding what you shared…" : "Looking up…");
    try {
      if (input.includes("@") && /@\w+\s*[{(]/.test(input)) {
        const drafts = importers().flatMap((i) => i.parse(input));
        const added = props.onAdd(drafts);
        finish([`Added ${added.length} of ${plural(drafts.length, "entry", "entries")}${drafts.length > added.length ? " (the rest were already in your library)" : ""}.`], added, false);
      } else {
        const lines = input.split(/\n+/).map((l) => l.trim()).filter(Boolean);
        const papers: Paper[] = [];
        let added = 0;
        let had = 0;
        const missed: string[] = [];
        const linksOnly: string[] = [];
        const pdfs: File[] = [];
        const pdfFailed: string[] = [];
        for (const line of lines) {
          // A link to a PDF (or to a page that only holds one) brings the file itself.
          const exact = lookups().find((l) => l.id === "arxiv" && l.matches(line));
          if (!exact && isPdfLink(line)) {
            try {
              setProgress(`Downloading ${new URL(line).hostname}…`);
              const f = await fetchPdf(line);
              pdfs.push(new File([f.bytes as Uint8Array<ArrayBuffer>], f.name, { type: f.type }));
              continue;
            } catch (e) {
              pdfFailed.push((e as Error).message);
              // Fall through: a DOI in the link can still find the paper.
            }
          }
          const lookup = lookups().find((l) => l.matches(line));
          // A publisher's page found by the DOI in its link: the PDF that page names is the fallback when no open copy turns up.
          if (lookup?.id === "doi" && /^https?:\/\//i.test(line)) rememberPdfLink([doiIn(line) ?? undefined, line], line);
          let draft: PaperDraft | null = null;
          try {
            draft = lookup ? await lookup.resolve(line) : null;
          } catch (e) {
            // The page service says the link is a PDF after all.
            if ((e as { status?: number }).status === 415 && /pdf/i.test((e as Error).message)) {
              const f = await fetchPdf(line);
              pdfs.push(new File([f.bytes as Uint8Array<ArrayBuffer>], f.name, { type: f.type }));
              continue;
            }
            throw e;
          }
          if (draft) {
            const fresh = props.onAdd([draft]);
            added += fresh.length;
            const p = fresh[0] ?? props.onFind(draft);
            if (p) papers.push(p);
            if (!fresh.length) had++;
          } else missed.push(line);
          const why = linkOnlyReason(draft?.url);
          if (why) linksOnly.push(why);
        }
        const files = pdfs.length ? await readFiles(pdfs, papers) : { lines: [], failed: false };
        finish(
          [
            added > 0 && `Added ${plural(added, "paper")}.`,
            had > 0 && !added && !pdfs.length && (lines.length > 1 ? `${had} already in your library.` : "Already in your library."),
            ...files.lines,
            pdfFailed.length > 0 && `Couldn't download the PDF: ${pdfFailed.join(" ")}`,
            missed.length > 0 && `Couldn't find: ${missed.join(", ")}`,
            linksOnly.length > 0 &&
              `${linksOnly.join(" ")} ${linksOnly.length > 1 ? "Those were" : "It was"} kept as a link, without a copy of the page. To keep a copy, open the page in your browser and use the Lightkone bookmark (below), or save the page there and add the file with Add files.`,
          ],
          papers,
          files.failed || pdfFailed.length > 0 || missed.length > 0 || linksOnly.length > 0,
        );
      }
      setText("");
    } catch (err) {
      setResult({ text: (err as Error).message, papers: [], tone: "bad" });
    } finally {
      setProgress(null);
      setWorking(false);
    }
  }

  async function onFile(file: File) {
    const text = await file.text();
    const drafts = importers().flatMap((i) => i.parse(text));
    const added = props.onAdd(drafts);
    finish([`Imported ${plural(added.length, "new paper")} from ${file.name} (${plural(drafts.length, "entry", "entries")}).`], added, false);
  }

  const shown = (result?.papers.slice(0, 5) ?? []).map((p) => props.library.find((q) => q.id === p.id) ?? p);
  return (
    <div class="overlay" onClick={(e) => e.target === e.currentTarget && props.onClose()}>
      <form class="panel" onSubmit={submit}>
        <div ref={top} class="add-head">
          <h2>Add papers</h2>
          <button type="button" class="icon-btn" aria-label="Close" title="Close (Esc)" onClick={props.onClose}>
            <Icon name="x" />
          </button>
        </div>
        {progress && (
          <div class="add-result busy" role="status">
            <span class="spinner" aria-hidden="true" /> {progress}
          </div>
        )}
        {result && (
          <div class={`add-result ${result.tone}`} role="status">
            <p>
              <Icon name={result.tone === "good" ? "check" : "info"} size={18} /> <span>{result.text}</span>
            </p>
            {shown.map((p) => (
              <button key={p.id} type="button" class="add-result-paper" onClick={() => props.onOpen(p.id)}>
                <span class="t">{p.title}</span>
                <span class="m">{[shortAuthors(p), p.year].filter(Boolean).join(" · ")}{p.pdf ? " · PDF" : ""}</span>
                <span class="go">Open <Icon name="chevron" size={14} /></span>
              </button>
            ))}
            {result.papers.length > shown.length && <p class="muted small">and {result.papers.length - shown.length} more, newest at the top of your library.</p>}
          </div>
        )}
        <p class="muted">
          Paste DOIs, arXiv ids or links (one per line), links to PDFs, or BibTeX entries. Add files takes PDFs and pages saved from your browser.
          {lookups().some((l) => l.id === "claude-find")
            ? " With a Claude key you can also paste any paper's page, or describe it: \"the 2017 transformer paper by Vaswani\"."
            : ""}
        </p>
        <textarea rows={shared && result ? 3 : 6} value={text} autoFocus={!shared} placeholder={"2106.09685\n10.1103/PhysRevLett.116.061102\nhttps://example.org/paper.pdf\n@article{...}"} onInput={(e) => setText(e.currentTarget.value)} />
        <div class="row">
          <button class="primary" type="submit" disabled={working || !props.canAdd}>{working ? "Looking up…" : "Add"}</button>
          <label class="button">
            Add files
            <input type="file" accept="application/pdf,.pdf,text/html,.html,.htm,.mhtml,.mht,multipart/related" multiple onChange={(e) => { const fs = [...(e.currentTarget.files ?? [])]; e.currentTarget.value = ""; fs.length && addPdfs(fs); }} />
          </label>
          <label class="button">
            Import a .bib file
            <input type="file" accept={importers().map((i) => i.accepts).join(",")} onChange={(e) => e.currentTarget.files?.[0] && onFile(e.currentTarget.files[0])} />
          </label>
        </div>
        <p class="muted small">
          On your phone, install Lightkone (browser menu → Install app), then share a paper's page, a link to a PDF, or a PDF file to it. On a computer, drop PDF files or saved pages anywhere on Lightkone, or drag this button to
          your bookmarks bar and click it on any page:{" "}
          <a class="bookmarklet" href={bookmarklet(location.origin + location.pathname)} onClick={(e) => e.preventDefault()}>
            + Lightkone
          </a>
          . On a paper it adds the paper; on any other page it saves the page as you see it, even from sites that turn Lightkone's page reader away.
        </p>
        <details class="muted small">
          <summary>The same bookmark in Chrome on a phone</summary>
          <p>
            Once: bookmark any page (menu → ☆), then edit that bookmark: name it <b>Lightkone</b> and paste this as its address.{" "}
            <button type="button" class="link" onClick={() => navigator.clipboard?.writeText(bookmarklet(location.origin + location.pathname)).then(() => setResult({ text: "Copied. Paste it as the bookmark's address.", papers: [], tone: "good" }))}>
              Copy the bookmark's address
            </button>
          </p>
          <p>Then on any page: tap the address bar, type Lightkone, and tap the bookmark with the star.</p>
        </details>
      </form>
    </div>
  );
}

const CITE_KEY = "lightkone.cite.style";

/** Copy the paper as a formatted citation: a short line for a post, APA, Markdown, \cite or BibTeX. */
function CiteMenu(props: { paper: Paper }) {
  const [open, setOpen] = useState(false);
  const [copied, setCopied] = useState<CiteStyle | null>(null);
  const last = (() => { try { return localStorage.getItem(CITE_KEY) as CiteStyle | null; } catch { return null; } })();
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!open) return;
    const close = (e: Event) => { if (!ref.current?.contains(e.target as Node)) setOpen(false); };
    const esc = (e: KeyboardEvent) => e.key === "Escape" && setOpen(false);
    document.addEventListener("pointerdown", close);
    document.addEventListener("keydown", esc);
    return () => { document.removeEventListener("pointerdown", close); document.removeEventListener("keydown", esc); };
  }, [open]);

  function copy(style: CiteStyle) {
    navigator.clipboard?.writeText(cite(props.paper, style)).then(() => {
      try { localStorage.setItem(CITE_KEY, style); } catch { /* private window */ }
      setCopied(style);
      setTimeout(() => { setCopied(null); setOpen(false); }, 900);
    });
  }

  const styles = last ? [...CITE_STYLES].sort((a, b) => (b.id === last ? 1 : 0) - (a.id === last ? 1 : 0)) : CITE_STYLES;
  return (
    <div class="cite-menu" ref={ref}>
      <button class="small" aria-haspopup="menu" aria-expanded={open} title="Copy a formatted citation" onClick={() => setOpen(!open)}>
        <Icon name="copy" size={15} /> Cite
      </button>
      {open && (
        <div class="cite-pop" role="menu">
          {styles.map((s) => (
            <button key={s.id} role="menuitem" class="cite-option" onClick={() => copy(s.id)}>
              <span class="cite-label">{copied === s.id ? "Copied" : s.label}</span>
              <span class="cite-preview">{cite(props.paper, s.id)}</span>
            </button>
          ))}
          <JournalStyles paper={props.paper} onCopied={() => setTimeout(() => setOpen(false), 900)} />
        </div>
      )}
    </div>
  );
}

/** One reference on its own needs no number: "[1] A. Author, …" → "A. Author, …". */
const alone = (text: string) => text.replace(/^\s*(?:\[\d+\]|\(\d+\)|\d+\.)\s+/, "");

/** The paper in journal styles from the Citation Style Language: the few chosen last, and a search over all of them. */
function JournalStyles(props: { paper: Paper; onCopied(): void }) {
  const [chosen, setChosen] = useState<CslStyle[]>(chosenStyles);
  const [shown, setShown] = useState<Map<string, string>>(new Map());
  const [copied, setCopied] = useState<string | null>(null);
  const [finding, setFinding] = useState(false);
  const [q, setQ] = useState("");
  const [all, setAll] = useState<CslStyle[] | null>(null);
  const [note, setNote] = useState<string | null>(null);

  useEffect(() => {
    let live = true;
    for (const s of chosen) {
      if (shown.has(s.id)) continue;
      formatBibliography([props.paper], s.id)
        .then(([text]) => live && setShown((m) => new Map(m).set(s.id, alone(text ?? ""))))
        .catch((e) => live && setShown((m) => new Map(m).set(s.id, `(${(e as Error).message})`)));
    }
    return () => { live = false; };
  }, [chosen, props.paper]);

  useEffect(() => {
    if (!finding || all) return;
    styleIndex().then(setAll, (e) => setNote((e as Error).message));
  }, [finding]);

  async function copy(s: CslStyle) {
    try {
      const [html] = await formatBibliography([props.paper], s.id, "html");
      const text = shown.get(s.id) ?? alone((await formatBibliography([props.paper], s.id))[0] ?? "");
      // Rich text keeps italics and bold when pasted into a document; plain text everywhere else.
      if (typeof ClipboardItem !== "undefined" && navigator.clipboard?.write) {
        await navigator.clipboard.write([new ClipboardItem({ "text/html": new Blob([html], { type: "text/html" }), "text/plain": new Blob([text], { type: "text/plain" }) })]);
      } else await navigator.clipboard?.writeText(text);
      setChosen(chooseStyle(s));
      setCopied(s.id);
      props.onCopied();
    } catch (e) {
      setNote((e as Error).message);
    }
  }

  function pick(s: CslStyle) {
    setChosen(chooseStyle(s));
    setFinding(false);
    setQ("");
  }

  const found = all ? findStyles(all, q) : [];
  return (
    <>
      {chosen.map((s) => (
        <button key={s.id} role="menuitem" class="cite-option csl" onClick={() => copy(s)}>
          <span class="cite-label">{copied === s.id ? "Copied" : s.title}</span>
          <span class="cite-preview">{shown.get(s.id) ?? "Formatting…"}</span>
        </button>
      ))}
      {finding ? (
        <div class="cite-find">
          <input type="search" autoFocus placeholder="Journal or style: Physical Review D, JCAP, Nature…" value={q} onInput={(e) => setQ(e.currentTarget.value)} aria-label="Find a citation style" />
          {!all && !note && <p class="muted small">Loading the list of styles…</p>}
          {found.map((s) => (
            <button key={s.id} role="menuitem" class="cite-option csl" onClick={() => pick(s)}>
              <span class="cite-label">{s.title}</span>
            </button>
          ))}
          {all && q.trim() && !found.length && <p class="muted small">No style matches. Try a shorter name.</p>}
        </div>
      ) : (
        <button role="menuitem" class="cite-option csl" onClick={() => setFinding(true)}>
          <span class="cite-label">Another journal's style…</span>
          <span class="cite-preview">Any of the 10,000+ styles Zotero and Mendeley use</span>
        </button>
      )}
      {note && <p class="error small">{note}</p>}
    </>
  );
}

/** A personal MCP address for the library in this person's own bucket or repository. */
function McpLink(props: { provider: string; config: Record<string, string>; storage: StorageAdapter | null }) {
  const [url, setUrl] = useState("");
  const [busy, setBusy] = useState(false);
  const [note, setNote] = useState("");
  const linkable = props.provider === "s3" || props.provider === "github";
  const where = JSON.stringify({ provider: props.provider, config: props.config });
  // The address made before for this storage, kept in the library (core/links.ts).
  useEffect(() => {
    setUrl("");
    setNote("");
    if (linkable && props.storage) keptLink(props.storage, "mcp", where).then((k) => k && setUrl(k.url), () => undefined);
  }, [where, props.storage]);

  async function make() {
    setBusy(true);
    setNote("");
    try {
      const r = await fetch(site("api/mcp-link"), { method: "POST", headers: { "Content-Type": "application/json" }, body: where });
      const body = await r.json().catch(() => ({ error: `The site answered ${r.status}.` }));
      if (!r.ok || !body.url) throw new Error(body.error ?? `The site answered ${r.status}.`);
      setUrl(body.url);
      if (props.storage) await keepLink(props.storage, "mcp", where, { url: body.url }).catch(() => setNote("Made, but it couldn't be kept in the library: copy it now."));
    } catch (e) {
      setNote((e as Error).message);
    } finally {
      setBusy(false);
    }
  }

  if (!linkable) {
    return (
      <p class="muted small">
        Claude on claude.ai, its apps and Claude Code can search and read your library, and add or tag papers, once the library is in an S3/R2
        bucket or a GitHub repository. A library kept only in this browser can't be reached from outside it.
      </p>
    );
  }
  return (
    <div>
      <p class="muted small">
        Claude on claude.ai, its apps and Claude Code can search and read your library, and add or tag papers. Make your own address, then add it
        in Claude under Settings → Connectors → Add custom connector. It uses the storage set above.
      </p>
      {url ? (
        <div class="mcp-link">
          <input readOnly value={url} onFocus={(e) => e.currentTarget.select()} />
          <div class="row">
            <button type="button" onClick={() => navigator.clipboard.writeText(url).then(() => setNote("Copied."))}>Copy address</button>
            <button type="button" class="link" disabled={busy} onClick={make}>{busy ? "Making…" : "Make a new address"}</button>
          </div>
          <p class="muted small">
            Treat it like a password: anyone with it can read and change your library. Your keys inside it are encrypted, and this site keeps no
            copy. To cut it off, replace the {props.provider === "github" ? "GitHub token" : "bucket's access key"} above.
          </p>
        </div>
      ) : (
        <div class="row">
          <button type="button" disabled={busy} onClick={make}>{busy ? "Checking your storage…" : "Make my AI app address"}</button>
        </div>
      )}
      {note && <p class="message">{note}</p>}
    </div>
  );
}

/** The e-reader catalog: its address for the reader, and the papers sent to it. */
function EreaderLink(props: { provider: string; config: Record<string, string>; storage: StorageAdapter | null }) {
  const [urls, setUrls] = useState<{ url: string; short?: string } | null>(null);
  const [busy, setBusy] = useState(false);
  const [note, setNote] = useState("");
  const [sent, setSent] = useState<Sent[] | null>(null);
  const linkable = props.provider === "s3" || props.provider === "github";
  const where = JSON.stringify({ provider: props.provider, config: props.config });
  useEffect(() => {
    setUrls(null);
    setNote("");
    if (linkable && props.storage) keptLink(props.storage, "opds", where).then((k) => k && setUrls({ url: k.url, short: k.short }), () => undefined);
  }, [where, props.storage]);
  useEffect(() => {
    if (props.storage) readSent(props.storage).then(setSent, () => setSent([]));
  }, [props.storage]);

  async function make() {
    setBusy(true);
    setNote("");
    try {
      const r = await fetch(site("api/ereader-link"), { method: "POST", headers: { "Content-Type": "application/json" }, body: where });
      const body = await r.json().catch(() => ({ error: `The site answered ${r.status}.` }));
      if (!r.ok || !body.url) throw new Error(body.error ?? `The site answered ${r.status}.`);
      setUrls(body);
      if (props.storage) await keepLink(props.storage, "opds", where, { url: body.url, short: body.short }).catch(() => setNote("Made, but it couldn't be kept in the library: copy it now."));
    } catch (e) {
      setNote((e as Error).message);
    } finally {
      setBusy(false);
    }
  }

  async function remove(id: string) {
    if (!props.storage) return;
    try {
      setSent(await unsend(id, props.storage));
    } catch (e) {
      setNote((e as Error).message);
    }
  }

  const address = urls?.short ?? urls?.url ?? "";
  return (
    <div>
      <p class="muted small">
        On a paper, <b>Send to e-reader</b> makes an EPUB for small e-ink readers (the Xteink X4, Kobo, Kindle, KOReader): the text reflows to the
        screen and each equation is a sharp picture. <b>Download for e-reader</b> saves the same file to load with the reader's app or over USB.
      </p>
      {!linkable ? (
        <p class="muted small">
          A catalog your reader downloads from over Wi-Fi needs the library in an S3/R2 bucket or a GitHub repository; a library kept only in this
          browser can't be reached from the reader. Download for e-reader works either way.
        </p>
      ) : urls ? (
        <div class="mcp-link">
          <input readOnly value={address} onFocus={(e) => e.currentTarget.select()} />
          <div class="row">
            <button type="button" onClick={() => navigator.clipboard.writeText(address).then(() => setNote("Copied."))}>Copy address</button>
            <button type="button" class="link" disabled={busy} onClick={make}>{busy ? "Making…" : "Make a new address"}</button>
          </div>
          <ol class="muted small">
            <li>On the reader, open the OPDS catalogs screen (on the Xteink X4: Settings, then OPDS; update its system first if it isn't there).</li>
            <li>Add a catalog named Lightkone, with this address. Leave the user name and password empty.</li>
            <li>Open it to see the papers you sent, and download one.</li>
          </ol>
          {!urls.short && (
            <p class="muted small">This address is long to type on a reader. Your site's host can make short ones by adding a KV namespace named LINKS (see the E-reader guide in the docs).</p>
          )}
          <p class="muted small">
            Anyone with it can download the papers you sent to the reader, and nothing else. Your keys inside it are encrypted, and this site keeps no
            copy. To cut it off, replace the {props.provider === "github" ? "GitHub token" : "bucket's access key"} above.
          </p>
        </div>
      ) : (
        <div class="row">
          <button type="button" disabled={busy} onClick={make}>{busy ? "Checking your storage…" : "Make my e-reader catalog address"}</button>
        </div>
      )}
      {sent && sent.length > 0 && (
        <details class="ereader-sent">
          <summary class="small">{sent.length} paper{sent.length === 1 ? "" : "s"} sent to the e-reader</summary>
          <ul>
            {sent.map((s) => (
              <li key={s.id} class="row small">
                <span class="grow">{s.title}</span>
                <button type="button" class="link" onClick={() => remove(s.id)}>Remove</button>
              </li>
            ))}
          </ul>
        </details>
      )}
      {note && <p class="message">{note}</p>}
    </div>
  );
}

function SettingsPanel(props: { settings: Settings; storage?: StorageAdapter | null; onSave(s: Settings): void; onClose(): void }) {
  const [draft, setDraft] = useState<Settings>({ ...props.settings });
  const providerId = draft["storage.provider"] || "browser";
  const provider = storageProviders().find((p) => p.id === providerId) ?? storageProviders()[0];
  const set = (k: string, v: string) => setDraft({ ...draft, [k]: v });
  const [kept, setKept] = useState<boolean | null>(null);
  const [passphrase, setPassphrase] = useState("");
  const [note, setNote] = useState("");
  useEffect(() => void persistStorage().then(setKept), []);

  async function backup() {
    const day = new Date().toISOString().slice(0, 10);
    download(`lightkone-settings-${day}.json`, await exportSettings(draft, passphrase), "application/json");
    setNote(passphrase ? "Exported, encrypted with your passphrase." : "Exported. The file holds your keys in plain text: keep it somewhere private.");
  }

  async function restore(file: File | undefined) {
    if (!file) return;
    try {
      setDraft(await importSettings(await file.text(), passphrase));
      setNote(`Read ${file.name}. Press Save to use these settings.`);
    } catch (e) {
      setNote((e as Error).message);
    }
  }

  return (
    <div class="overlay" onClick={(e) => e.target === e.currentTarget && props.onClose()}>
      <form class="panel wide" onSubmit={(e) => { e.preventDefault(); props.onSave(draft); props.onClose(); }}>
        <h2>Settings</h2>
        <p class="muted small">
          Settings, keys and tokens are kept in this browser only
          {kept === true ? ", and the browser has agreed to keep them until you clear this site's data." : kept === false ? ". This browser may clear them if it runs low on space, so keep a backup." : "."}
        </p>

        <h3>Where your library lives</h3>
        <div class="providers">
          {storageProviders().map((p) => (
            <label key={p.id} class={`provider ${p.id === provider.id ? "on" : ""}`}>
              <input type="radio" name="provider" checked={p.id === provider.id} onChange={() => set("storage.provider", p.id)} />
              <strong>{p.label}</strong>
              <span class="muted small">{p.description}</span>
            </label>
          ))}
        </div>
        {provider.fields.map((f) => (
          <FieldInput key={f.name} field={f} value={draft[`storage.${provider.id}.${f.name}`] ?? ""} onInput={(v) => set(`storage.${provider.id}.${f.name}`, v)} />
        ))}
        {provider.id !== "browser" && <StorageCheck key={provider.id} provider={provider.id} config={storageConfig(draft, provider.id)} />}

        {allPlugins()
          .filter((p) => p.settings?.length)
          .map((p) => (
            <div key={p.id}>
              <h3>{p.name}</h3>
              {p.description && <p class="muted small">{p.description}</p>}
              {p.settings!.map((f) => (
                <FieldInput key={f.name} field={f} value={draft[`${p.id}.${f.name}`] ?? ""} onInput={(v) => set(`${p.id}.${f.name}`, v)} />
              ))}
            </div>
          ))}

        <h3>Plugins</h3>
        <p class="muted small">
          Installed: {allPlugins().map((p) => p.name).join(", ")}. Add more by URL, one per line. A plugin is an ES module whose default export
          is a Lightkone plugin; it runs with full access to this page, so only add code you trust.
        </p>
        <textarea rows={2} value={draft["plugins.urls"] ?? ""} placeholder="https://example.com/my-plugin.js" onInput={(e) => set("plugins.urls", e.currentTarget.value)} />

        <h3>Claude and other AI apps (MCP)</h3>
        <McpLink provider={providerId} config={storageConfig(draft, providerId)} storage={props.storage ?? null} />

        <h3>E-reader</h3>
        <EreaderLink provider={providerId} config={storageConfig(draft, providerId)} storage={props.storage ?? null} />

        <h3>Backup</h3>
        <p class="muted small">Save these settings to a file, or load them on another device. With a passphrase, the file is encrypted.</p>
        <label class="field">
          <span>Passphrase (optional)</span>
          <input type="password" autoComplete="new-password" value={passphrase} onInput={(e) => setPassphrase(e.currentTarget.value)} />
        </label>
        <div class="row">
          <button type="button" onClick={backup}>Export settings</button>
          <label class="button">
            Import settings
            <input type="file" accept=".json,application/json" hidden onChange={(e) => { restore(e.currentTarget.files?.[0]); e.currentTarget.value = ""; }} />
          </label>
        </div>
        {note && <p class="message">{note}</p>}

        <div class="row">
          <button class="primary" type="submit">Save</button>
          <button type="button" class="ghost" onClick={props.onClose}>Cancel</button>
        </div>
        <VersionLine />
      </form>
    </div>
  );
}

/** Try the storage settings before saving them, and say what to fix. */
function StorageCheck(props: { provider: string; config: Record<string, string> }) {
  const [busy, setBusy] = useState(false);
  const [report, setReport] = useState<CheckReport | null>(null);
  const [note, setNote] = useState("");
  // A changed setting makes an old report stale.
  const configKey = JSON.stringify(props.config);
  useEffect(() => setReport(null), [configKey]);
  const origin = location.origin;
  const siteRoot = site("");

  async function run() {
    const p = storageProviders().find((x) => x.id === props.provider);
    if (!p) return;
    setBusy(true);
    setNote("");
    setReport(await checkStorage(props.provider, props.config, () => p.create(props.config), origin).finally(() => setBusy(false)));
  }
  const copy = (text: string, done: string) => navigator.clipboard?.writeText(text).then(() => setNote(done), () => setNote("Could not copy: select the text and copy it by hand."));

  return (
    <div class="storage-check">
      <div class="row">
        <button type="button" disabled={busy} onClick={run}>{busy ? "Checking…" : "Check these settings"}</button>
        <a class="muted small" href={site("docs/setup-with-ai.html")} target="_blank" rel="noopener">Set up with AI</a>
      </div>
      {report && (
        <div class={`message check ${report.ok ? "good" : "bad"}`} role="status">
          <ul class="check-steps">
            {report.steps.filter((s) => s.state !== "skipped" || !report.ok).map((s) => (
              <li key={s.id} class={s.state}>
                <span aria-hidden="true">{s.state === "ok" ? "✓" : s.state === "failed" ? "✗" : "·"}</span> {s.label}
                {s.detail && <span class="muted small"> · {s.detail}</span>}
              </li>
            ))}
          </ul>
          {report.ok ? (
            <p class="small">All good. Press Save to use this library.</p>
          ) : report.diagnosis && (
            <>
              <p><strong>{report.diagnosis.title}.</strong> {report.diagnosis.fix}</p>
              {report.cors && report.diagnosis.kind === "cors" && (
                <>
                  <pre class="cors">{report.cors}</pre>
                  <button type="button" class="link" onClick={() => copy(report.cors!, "CORS rule copied.")}>Copy the CORS rule</button>
                </>
              )}
              <button type="button" class="link" onClick={() => copy(reportForAssistant(report, props.config, origin, siteRoot), "Copied, without your keys. Paste it into Claude or another assistant.")}>
                Copy for an AI assistant
              </button>
            </>
          )}
        </div>
      )}
      {note && <p class="muted small">{note}</p>}
    </div>
  );
}

function FieldInput(props: { field: { name: string; label: string; type?: string; placeholder?: string; help?: string }; value: string; onInput(v: string): void }) {
  const f = props.field;
  return (
    <label class="field">
      <span>{f.label}</span>
      {f.type === "checkbox" ? (
        <input type="checkbox" class="check" checked={props.value !== "off"} onChange={(e) => props.onInput(e.currentTarget.checked ? "" : "off")} />
      ) : f.type === "textarea" ? (
        <textarea value={props.value} placeholder={f.placeholder} onInput={(e) => props.onInput(e.currentTarget.value)} />
      ) : (
        f.type === "password" ? (
          <input type="password" autoComplete="off" value={props.value} placeholder={f.placeholder} onInput={(e) => props.onInput(e.currentTarget.value)} />
        ) : (
          <input type="text" autoComplete="off" value={props.value} placeholder={f.placeholder} onInput={(e) => props.onInput(e.currentTarget.value)} />
        )
      )}
      {f.help && <span class="muted small">{f.help}</span>}
    </label>
  );
}
