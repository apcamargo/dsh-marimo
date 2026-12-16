/**
 * Test the composer button's rendering and clicks without a browser.
 * @module @apcamargo/dsh-marimo/client-test
 */

import assert from "node:assert/strict";
import { after, afterEach, beforeEach, test } from "node:test";

let definition;
const windowCalls = [];
const previousWindow = globalThis.window;
const previousStorage = Object.getOwnPropertyDescriptor(globalThis, "localStorage");
let storage;

globalThis.window = {
	__ModuleLoader__: {
		load(value) {
			definition = value;
		},
	},
	open(...args) {
		windowCalls.push(args);
		return null;
	},
};

await import("../client.js");
if (definition === undefined) throw new Error("client.js did not register its module definition");

after(() => {
	if (previousWindow === undefined) delete globalThis.window;
	else globalThis.window = previousWindow;
});

/** A small synchronous Storage implementation for the persistence tests. */
function createStorage() {
	const values = new Map();
	return {
		getItem(key) {
			return values.has(key) ? values.get(key) : null;
		},
		setItem(key, value) {
			values.set(key, String(value));
		},
		removeItem(key) {
			values.delete(key);
		},
	};
}

beforeEach(() => {
	windowCalls.length = 0;
	storage = createStorage();
	Object.defineProperty(globalThis, "localStorage", { value: storage, configurable: true, writable: true });
});

afterEach(() => {
	if (previousStorage !== undefined) Object.defineProperty(globalThis, "localStorage", previousStorage);
	else delete globalThis.localStorage;
});

const STORAGE_KEY = "dsh-marimo:notebook-tab:v2:session-test";
const LEGACY_STORAGE_KEY = "dsh-marimo:notebook-tab:v1:session-test";
const URL = "http://localhost:2718";
const PAIRING = { active: true, url: URL, notebookName: "analysis.py", pairingId: "pairing-1" };

const storedRecord = (key = STORAGE_KEY) => {
	const raw = storage.getItem(key);
	return raw === null ? null : JSON.parse(raw);
};

/** Run a callback while capturing console warnings. */
function captureWarnings(callback) {
	const warnings = [];
	const original = console.warn;
	console.warn = (...args) => { warnings.push(args.join(" ")); };
	try {
		const result = callback();
		return { result, warnings };
	} finally {
		console.warn = original;
	}
}

function element(type, props, ...children) {
	return { type, props: props ?? {}, children };
}

/**
 * Install a fresh plugin instance and return a component renderer.
 */
function setup(options = {}) {
	const sessionId = options.sessionId ?? "session-test";
	const sidebar = options.sidebar ?? createSidebar({ mounted: sessionId });
	const pairing = Object.hasOwn(options, "pairing") ? options.pairing : PAIRING;
	let registration;
	let hookIndex = 0;
	let pendingEffects = [];
	const hooks = [];
	const React = {
		createElement: element,
		useState(initial) {
			const index = hookIndex++;
			if (hooks[index] === undefined) hooks[index] = { value: initial };
			return [hooks[index].value, () => {}];
		},
		useEffect(callback, dependencies) {
			const index = hookIndex++;
			const previous = hooks[index];
			const changed = previous === undefined
				|| dependencies === undefined
				|| previous.dependencies === undefined
				|| dependencies.length !== previous.dependencies.length
				|| dependencies.some((value, position) => !Object.is(value, previous.dependencies[position]));
			if (changed) pendingEffects.push(callback);
			hooks[index] = { dependencies };
		},
	};
	const services = {
		sidebarRight: sidebar.sidebarRight,
		sidebarRightTabs: sidebar.sidebarRightTabs,
	};
	const ctx = {
		effect(callback) {
			return callback();
		},
		locale: {
			register() {
				return () => {};
			},
			bind() {
				return (key) => key;
			},
		},
		slots: {
			inject(_name, callback) {
				return callback();
			},
			register(options, component) {
				registration = { options, component };
				return () => {};
			},
		},
		sessions: {
			binding() {
				return undefined;
			},
		},
		get(name) {
			return services[name];
		},
		sidebarRight: services.sidebarRight,
		sidebarRightTabs: services.sidebarRightTabs,
	};

	const plugin = definition.factory((name) => {
		if (name === "react") return React;
		throw new Error(`unexpected client module: ${name}`);
	});
	plugin.apply(ctx);
	if (registration === undefined) throw new Error("client.js did not register the composer dock entry");

	const injected = registration.options.inject(sessionId);
	const render = (...values) => {
		const value = values.length === 0 ? pairing : values[0];
		hookIndex = 0;
		pendingEffects = [];
		const component = registration.component({
			...injected,
			usePairing: (select) => select(value),
			useSidebarMounted: (select) => select(injected.hooks.sidebarMounted.getSnapshot()),
			useBrowserAvailable: (select) => select(injected.hooks.browserAvailable.getSnapshot()),
		});
		const effects = pendingEffects;
		pendingEffects = [];
		for (const effect of effects) effect();
		return component;
	};
	return { sidebar, injected, render, button: render(pairing) };
}

/**
 * Model mounted-Session navigation, the per-Session tab inventory, and cleanup.
 */
function createSidebar({ mounted = "session-test", hasBrowserTab = true, tabs = [] } = {}) {
	let currentMounted = mounted;
	let browserAvailable = hasBrowserTab;
	let serial = 0;
	const listeners = new Set();
	const tabListeners = new Set();
	const openTabs = [];
	const activeBySession = new Map();
	const nextTabNumber = new Map();
	const calls = { openTab: [], focus: [], close: [] };

	for (const initial of tabs) {
		const tab = {
			sessionId: initial.sessionId,
			tabId: initial.tabId,
			kind: initial.kind ?? "browser",
			contentId: initial.contentId ?? `content-${initial.tabId}`,
		};
		openTabs.push(tab);
		if (!activeBySession.has(tab.sessionId)) activeBySession.set(tab.sessionId, tab.tabId);
		const match = /^tab(\d+)$/.exec(tab.tabId);
		if (match !== null) {
			nextTabNumber.set(tab.sessionId, Math.max(nextTabNumber.get(tab.sessionId) ?? 0, Number(match[1])));
		}
	}

	const mintTabId = (sessionId) => {
		const next = (nextTabNumber.get(sessionId) ?? 0) + 1;
		nextTabNumber.set(sessionId, next);
		return `tab${next}`;
	};
	const requireMounted = () => {
		if (currentMounted === undefined) throw new Error("sidebarRight: no session surface is mounted");
		return currentMounted;
	};
	const sidebarRight = {
		openTabs: {
			getSnapshot() {
				return openTabs.slice();
			},
		},
		mounted: {
			getSnapshot() {
				return currentMounted;
			},
			subscribe(listener) {
				listeners.add(listener);
				return () => listeners.delete(listener);
			},
		},
		active() {
			if (currentMounted === undefined) return undefined;
			const tabId = activeBySession.get(currentMounted);
			const tab = openTabs.find((entry) => entry.sessionId === currentMounted && entry.tabId === tabId);
			return tab === undefined ? undefined : { id: tab.tabId, kind: tab.kind, contentId: tab.contentId };
		},
		openTab(kind, options) {
			const sessionId = requireMounted();
			const tab = {
				sessionId,
				tabId: mintTabId(sessionId),
				kind,
				contentId: `browser-content-${serial++}`,
			};
			openTabs.push(tab);
			activeBySession.set(sessionId, tab.tabId);
			calls.openTab.push({ sessionId, kind, options });
		},
		focus(tabId) {
			calls.focus.push({ sessionId: currentMounted, tabId });
			if (currentMounted === undefined) return;
			if (openTabs.some((tab) => tab.sessionId === currentMounted && tab.tabId === tabId)) {
				activeBySession.set(currentMounted, tabId);
			}
		},
		close(tabId) {
			const sessionId = requireMounted();
			calls.close.push({ sessionId, tabId });
			const index = openTabs.findIndex((tab) => tab.sessionId === sessionId && tab.tabId === tabId);
			if (index === -1) return;
			openTabs.splice(index, 1);
			if (activeBySession.get(sessionId) === tabId) activeBySession.delete(sessionId);
		},
	};
	const sidebarRightTabs = {
		get(kind) {
			return kind === "browser" && browserAvailable ? { id: "browser" } : undefined;
		},
		subscribe(listener) {
			tabListeners.add(listener);
			return () => tabListeners.delete(listener);
		},
	};

	return {
		sidebarRight,
		sidebarRightTabs,
		calls,
		tabsFor(sessionId) {
			return openTabs.filter((tab) => tab.sessionId === sessionId);
		},
		setMounted(sessionId) {
			if (currentMounted === sessionId) return;
			currentMounted = sessionId;
			for (const listener of listeners) listener();
		},
		dropTab(sessionId, tabId) {
			const index = openTabs.findIndex((tab) => tab.sessionId === sessionId && tab.tabId === tabId);
			if (index !== -1) openTabs.splice(index, 1);
			if (activeBySession.get(sessionId) === tabId) activeBySession.delete(sessionId);
		},
		setBrowserAvailable(available) {
			if (browserAvailable === available) return;
			browserAvailable = available;
			for (const listener of tabListeners) listener();
		},
	};
}

function click(button) {
	button.props.onClick({ preventDefault() {} });
}

test("shows the notebook name and the URL tooltip", () => {
	const { button } = setup();
	assert.equal(button.props.title, URL);
	assert.equal(button.props["aria-label"], "analysis.py");
	assert.equal(button.children[1].children[0], "analysis.py");
});

test("falls back to the URL when the notebook name is missing", () => {
	const { button } = setup({ pairing: { active: true, url: URL } });
	assert.equal(button.props["aria-label"], URL);
	assert.equal(button.children[1].children[0], URL);
});

test("opens the notebook in a sidebar Browser tab", () => {
	const sidebar = createSidebar();
	const { button } = setup({ sidebar });
	click(button);
	assert.deepEqual(sidebar.calls.openTab, [{
		sessionId: "session-test",
		kind: "browser",
		options: { params: { url: URL } },
	}]);
	assert.deepEqual(windowCalls, []);
	assert.deepEqual(storedRecord(), {
		version: 2,
		pairingId: "pairing-1",
		tabId: "tab1",
		contentId: "browser-content-0",
	});
});

test("focuses the remembered tab instead of opening another", () => {
	const sidebar = createSidebar();
	const { button } = setup({ sidebar });
	click(button);
	click(button);
	assert.equal(sidebar.calls.openTab.length, 1);
	assert.deepEqual(sidebar.calls.focus, [{ sessionId: "session-test", tabId: "tab1" }]);
});

test("opens a new tab when the remembered tab was closed", () => {
	const sidebar = createSidebar();
	const { button, render } = setup({ sidebar });
	click(button);
	sidebar.dropTab("session-test", "tab1");
	click(button);
	assert.equal(sidebar.calls.openTab.length, 2);
	assert.deepEqual(sidebar.calls.focus, []);
	assert.deepEqual(sidebar.tabsFor("session-test").map((tab) => tab.tabId), ["tab2"]);

	render({ active: false });
	assert.deepEqual(sidebar.calls.close, [{ sessionId: "session-test", tabId: "tab2" }]);
});

test("closes the opened tab when the pairing becomes inactive", () => {
	const sidebar = createSidebar();
	const { button, render } = setup({ sidebar });
	click(button);
	assert.deepEqual(sidebar.calls.close, []);
	assert.equal(render({ active: false }), null);
	assert.deepEqual(sidebar.calls.close, [{ sessionId: "session-test", tabId: "tab1" }]);
	assert.equal(storedRecord(), null);
});

test("leaves browser tabs that predate the click open", () => {
	const sidebar = createSidebar({ tabs: [{
		sessionId: "session-test",
		tabId: "user-tab",
		kind: "browser",
		contentId: "user-content",
	}] });
	const { button, render } = setup({ sidebar });
	click(button);
	render({ active: false });
	assert.deepEqual(sidebar.calls.close, [{ sessionId: "session-test", tabId: "tab1" }]);
	assert.deepEqual(sidebar.tabsFor("session-test").map((tab) => tab.tabId), ["user-tab"]);
});

test("a reload remembers the opened tab", () => {
	const sidebar = createSidebar();
	const first = setup({ sidebar });
	click(first.button);
	assert.equal(sidebar.calls.openTab.length, 1);
	assert.deepEqual(storedRecord(), {
		version: 2,
		pairingId: "pairing-1",
		tabId: "tab1",
		contentId: "browser-content-0",
	});

	const second = setup({ sidebar });
	click(second.button);
	assert.equal(sidebar.calls.openTab.length, 1);
	assert.deepEqual(sidebar.calls.focus, [{ sessionId: "session-test", tabId: "tab1" }]);
});

test("a reload can still close the remembered tab", () => {
	const sidebar = createSidebar();
	const first = setup({ sidebar });
	click(first.button);

	const second = setup({ sidebar });
	second.render({ active: false });
	assert.deepEqual(sidebar.calls.close, [{ sessionId: "session-test", tabId: "tab1" }]);
	assert.equal(storedRecord(), null);
});

test("waits for the pairing projection before closing a restored tab", () => {
	const sidebar = createSidebar();
	const first = setup({ sidebar });
	click(first.button);

	const second = setup({ sidebar, pairing: undefined });
	assert.equal(second.button, null);
	assert.deepEqual(sidebar.calls.close, []);
	assert.notEqual(second.render(PAIRING), null);
	assert.deepEqual(sidebar.calls.close, []);
	assert.equal(sidebar.tabsFor("session-test").length, 1);
});

test("ignores a stored record whose content identity changed", () => {
	const sidebar = createSidebar({ tabs: [{
		sessionId: "session-test",
		tabId: "tab1",
		kind: "browser",
		contentId: "current-content",
	}] });
	storage.setItem(STORAGE_KEY, JSON.stringify({
		version: 2,
		pairingId: "pairing-1",
		tabId: "tab1",
		contentId: "stale-content",
	}));
	const { button, render } = setup({ sidebar });
	click(button);
	assert.deepEqual(sidebar.calls.focus, []);
	assert.equal(sidebar.calls.openTab.length, 1);
	render({ active: false });
	assert.deepEqual(sidebar.tabsFor("session-test").map((tab) => tab.tabId), ["tab1"]);
});

test("ignores a stored record for a tab of another kind", () => {
	const sidebar = createSidebar({ tabs: [{
		sessionId: "session-test",
		tabId: "tab1",
		kind: "guide",
		contentId: "guide-content",
	}] });
	storage.setItem(STORAGE_KEY, JSON.stringify({
		version: 2,
		pairingId: "pairing-1",
		tabId: "tab1",
		contentId: "guide-content",
	}));
	const { button } = setup({ sidebar });
	click(button);
	assert.deepEqual(sidebar.calls.focus, []);
	assert.equal(sidebar.calls.openTab.length, 1);
});

test("discards malformed stored JSON with a warning", () => {
	storage.setItem(STORAGE_KEY, "{not-json");
	const sidebar = createSidebar();
	let setupResult;
	const { warnings } = captureWarnings(() => {
		setupResult = setup({ sidebar });
		click(setupResult.button);
	});
	assert.ok(setupResult.sidebar.calls.openTab.length === 1);
	assert.deepEqual(storedRecord(), {
		version: 2,
		pairingId: "pairing-1",
		tabId: "tab1",
		contentId: "browser-content-0",
	});
	assert.match(warnings.join("\n"), /could not parse the notebook tab record/);
});

test("storage failures fall back to in-memory tracking", () => {
	const sidebar = createSidebar();
	storage.getItem = () => { throw new Error("storage read denied"); };
	storage.setItem = () => { throw new Error("storage write denied"); };
	let plugin;
	const { warnings } = captureWarnings(() => {
		plugin = setup({ sidebar });
		click(plugin.button);
		click(plugin.button);
	});
	assert.equal(sidebar.calls.openTab.length, 1);
	assert.deepEqual(sidebar.calls.focus, [{ sessionId: "session-test", tabId: "tab1" }]);
	assert.match(warnings.join("\n"), /could not read the notebook tab record/);
	assert.match(warnings.join("\n"), /could not write the notebook tab record/);
});

test("a button for a non-selected Session does nothing and keeps its record", () => {
	const sidebar = createSidebar({
		mounted: "session-b",
		tabs: [{
			sessionId: "session-a",
			tabId: "tab1",
			kind: "browser",
			contentId: "session-a-content",
		}],
	});
	const b = setup({ sidebar, sessionId: "session-b" });
	assert.notEqual(b.button, null);
	click(b.button);
	assert.equal(sidebar.calls.openTab.length, 1);
	assert.deepEqual(sidebar.calls.openTab[0].sessionId, "session-b");
	assert.equal(sidebar.tabsFor("session-b")[0].tabId, "tab1");

	sidebar.setMounted("session-a");
	assert.equal(b.render(PAIRING), null);
	assert.equal(b.render({ active: false }), null);
	assert.deepEqual(sidebar.calls.close, []);
	assert.notEqual(storage.getItem("dsh-marimo:notebook-tab:v2:session-b"), null);
	assert.deepEqual(sidebar.tabsFor("session-a").map((tab) => tab.tabId), ["tab1"]);

	sidebar.setMounted("session-b");
	assert.equal(b.render({ active: false }), null);
	assert.deepEqual(sidebar.calls.close, [{ sessionId: "session-b", tabId: "tab1" }]);
	assert.equal(storage.getItem("dsh-marimo:notebook-tab:v2:session-b"), null);
	assert.deepEqual(sidebar.tabsFor("session-a").map((tab) => tab.tabId), ["tab1"]);
});

test("a failed close keeps the record and surfaces the error", () => {
	const sidebar = createSidebar();
	const plugin = setup({ sidebar });
	click(plugin.button);
	const originalClose = sidebar.sidebarRight.close;
	sidebar.sidebarRight.close = () => {
		throw new Error("sidebarRight: no session surface is mounted");
	};
	assert.throws(() => plugin.render({ active: false }), /no session surface is mounted/);
	assert.notEqual(storedRecord(), null);
	assert.equal(sidebar.tabsFor("session-test").length, 1);

	sidebar.sidebarRight.close = originalClose;
	plugin.render(PAIRING);
	plugin.render({ active: false });
	assert.equal(storedRecord(), null);
	assert.equal(sidebar.tabsFor("session-test").length, 0);
});

test("clears a record whose tab was closed outside the plugin", () => {
	const sidebar = createSidebar();
	const plugin = setup({ sidebar });
	click(plugin.button);
	sidebar.dropTab("session-test", "tab1");
	plugin.render({ active: false });
	assert.deepEqual(sidebar.calls.close, []);
	assert.equal(storedRecord(), null);
});

test("does not reuse a tab from an earlier pairing generation", () => {
	const sidebar = createSidebar();
	const first = setup({ sidebar });
	click(first.button);

	const nextPairing = {
		active: true,
		url: "http://localhost:2720",
		notebookName: "other.py",
		pairingId: "pairing-2",
	};
	const second = setup({ sidebar, pairing: nextPairing });
	assert.deepEqual(sidebar.calls.close, [{ sessionId: "session-test", tabId: "tab1" }]);
	click(second.button);
	assert.deepEqual(sidebar.calls.focus, []);
	assert.equal(sidebar.calls.openTab.length, 2);
	assert.deepEqual(sidebar.calls.openTab[1].options, { params: { url: nextPairing.url } });
	assert.equal(storedRecord().pairingId, nextPairing.pairingId);
	assert.equal(storedRecord().tabId, "tab2");
});

test("reconciles a stale tab after pairing changed while the Session was off screen", () => {
	const sidebar = createSidebar();
	const plugin = setup({ sidebar });
	click(plugin.button);
	sidebar.setMounted("session-other");
	plugin.render({ active: false });
	const nextPairing = {
		active: true,
		url: "http://localhost:2720",
		notebookName: "other.py",
		pairingId: "pairing-2",
	};
	plugin.render(nextPairing);
	assert.deepEqual(sidebar.calls.close, []);

	sidebar.setMounted("session-test");
	const button = plugin.render(nextPairing);
	assert.notEqual(button, null);
	assert.deepEqual(sidebar.calls.close, [{ sessionId: "session-test", tabId: "tab1" }]);
	assert.deepEqual(sidebar.calls.focus, []);
	click(button);
	assert.equal(sidebar.calls.openTab.length, 2);
	assert.deepEqual(sidebar.calls.openTab[1].options, { params: { url: nextPairing.url } });
	assert.equal(storedRecord().pairingId, nextPairing.pairingId);
});

test("a legacy record cannot be reused without a pairing identity", () => {
	const sidebar = createSidebar({ tabs: [{
		sessionId: "session-test",
		tabId: "tab1",
		kind: "browser",
		contentId: "legacy-content",
	}] });
	storage.setItem(LEGACY_STORAGE_KEY, JSON.stringify({
		version: 1,
		tabId: "tab1",
		contentId: "legacy-content",
	}));
	const pairingWithoutId = { active: true, url: URL, notebookName: "analysis.py" };
	const { button, render } = setup({ sidebar, pairing: pairingWithoutId });
	assert.notEqual(button, null);
	assert.deepEqual(sidebar.calls.close, []);
	click(button);
	assert.deepEqual(sidebar.calls.focus, []);
	assert.deepEqual(sidebar.calls.close, [{ sessionId: "session-test", tabId: "tab1" }]);
	assert.equal(sidebar.calls.openTab.length, 1);
	assert.equal(storage.getItem(LEGACY_STORAGE_KEY), null);
	assert.equal(storedRecord(), null);
	render({ active: false });
	assert.deepEqual(sidebar.tabsFor("session-test").map((tab) => tab.tabId), ["tab2"]);
});

test("hides the button while Browser is unavailable and still closes its tab", () => {
	const sidebar = createSidebar({ hasBrowserTab: false });
	const { button, render } = setup({ sidebar });
	assert.equal(button, null);
	sidebar.setBrowserAvailable(true);
	const available = render(PAIRING);
	assert.notEqual(available, null);
	click(available);
	assert.equal(sidebar.calls.openTab.length, 1);

	sidebar.setBrowserAvailable(false);
	assert.equal(render(PAIRING), null);
	assert.equal(sidebar.tabsFor("session-test").length, 1);
	assert.equal(render({ active: false }), null);
	assert.deepEqual(sidebar.calls.close, [{ sessionId: "session-test", tabId: "tab1" }]);
	assert.equal(storedRecord(), null);
});
