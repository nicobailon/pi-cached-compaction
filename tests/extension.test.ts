import assert from "node:assert/strict";
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";

// Deliberately small API double; no provider/network requests are made.
test("commands persist exact model opt-ins; disabled hooks are inert; summaries inherit session thinking", async () => {
	const dir = mkdtempSync(join(tmpdir(), "pcc-extension-"));
	const previousDir = process.env.PI_CODING_AGENT_DIR;
	const previousRetention = process.env.PI_CACHE_RETENTION;
	const previousMarker = process.env.PI_CACHED_COMPACTION_RETENTION;
	process.env.PI_CODING_AGENT_DIR = dir;
	delete process.env.PI_CACHE_RETENTION;
	const { default: extension } = await import("../index.ts");
	const handlers = new Map<string, (...args: any[]) => any>();
	const commands = new Map<string, any>();
	const notices: string[] = [];
	const optionsSeen: any[] = [];
	const payloads: any[] = [];
	const entries: any[] = [];
	const usage = { input: 20, cacheRead: 100, cacheWrite: 0, output: 10, totalTokens: 130, cost: { input: 0, cacheRead: 0, cacheWrite: 0, output: 0, total: 0 } };
	const model = { provider: "local", id: "org/model", api: "openai-completions", maxTokens: 8192, cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 } };
	let busy = false;
	let thinkingLevel = "high";
	const runtime = {
		streamSimple(_model: any, context: any, options: any) {
			optionsSeen.push(options);
			const rebuilt = { model: _model.id, messages: context.messages.map((m: any) => ({ role: m.role, content: typeof m.content === "string" ? m.content : m.content.map((c: any) => c.text ?? "").join("") })), ...(options.reasoning ? { reasoning_effort: options.reasoning } : {}) };
			const payload = options.onPayload(rebuilt);
			payloads.push(payload);
			return { result: async () => ({ role: "assistant", content: [{ type: "text", text: "## Goal\nContinue the work." }], stopReason: "stop", usage }) };
		},
	};
	const originalStream = runtime.streamSimple;
	const ctx: any = {
		model, hasUI: true, cwd: dir,
		isIdle: () => !busy, hasPendingMessages: () => false,
		modelRegistry: { runtime, getAll: () => [], streamSimple: (...args: any[]) => (runtime.streamSimple as any)(...args) },
		sessionManager: { getSessionId: () => "test", getBranch: () => entries, getSessionFile: () => undefined },
		ui: { notify: (text: string) => notices.push(text), setStatus: () => {}, theme: { fg: (_: string, text: string) => text } },
	};
	const pi = {
		on: (event: string, handler: (...args: any[]) => any) => handlers.set(event, handler),
		registerCommand: (name: string, command: any) => commands.set(name, command),
		registerEntryRenderer: () => {},
		appendEntry: () => assert.fail("disabled compaction must not add cards"),
		getThinkingLevel: () => thinkingLevel,
		setThinkingLevel: () => assert.fail("must not change the agent's thinking level"),
	};
	const emit = (event: string, data: any = {}) => handlers.get(event)!(data, ctx);
	try {
		process.env.PI_CACHE_RETENTION = process.env.PI_CACHED_COMPACTION_RETENTION = "long";
		extension(pi as unknown as ExtensionAPI);
		assert.equal(process.env.PI_CACHE_RETENTION, undefined);
		assert.equal(process.env.PI_CACHED_COMPACTION_RETENTION, undefined);
		await emit("session_start");
		const command = (args: string) => commands.get("cached-compaction").handler(args, ctx);
		const capture = async () => {
			await emit("context_with_system", { messages: [{ role: "user", content: "old", timestamp: 1 }] });
			return emit("before_provider_request", { payload: { model: model.id, messages: [{ role: "user", content: "old" }], reasoning_effort: "high" } });
		};
		assert.equal(await capture(), undefined);
		assert.equal(await emit("session_before_compact"), undefined);
		await emit("session_compact");
		await emit("session_compact_failed");
		assert.equal(existsSync(join(dir, "cached-compaction.jsonl")), false);
		assert.equal(process.env.PI_CACHE_RETENTION, undefined);

		await command("toggle");
		const saved = JSON.parse(readFileSync(join(dir, "settings.json"), "utf8"));
		assert.deepEqual(saved.cachedCompaction.models["local/org/model"], { enabled: true });
		await command("status");
		assert.match(notices.at(-1)!, /enabled for this model: yes/);
		assert.match(notices.at(-1)!, /no request since/);
		busy = true;
		await command("off");
		assert.match(notices.at(-1)!, /Wait for/);
		busy = false;
		for (const invalid of ["on extra", "thinking low", "reasoning-cache-neutral on"]) {
			await command(invalid);
			assert.match(notices.at(-1)!, /Usage/);
		}
		assert.deepEqual(JSON.parse(readFileSync(join(dir, "settings.json"), "utf8")), saved);
		assert.deepEqual(commands.get("cached-compaction").getArgumentCompletions("").map((item: any) => item.value), ["toggle", "on", "off", "status", "cache-flag"]);

		entries.push(
			{ type: "message", id: "old", parentId: null, timestamp: "", message: { role: "user", content: "old", timestamp: 1 } },
			{ type: "message", id: "reply", parentId: "old", timestamp: "", message: { role: "assistant", content: [{ type: "text", text: "done" }], stopReason: "stop", usage, timestamp: Date.now() } },
			{ type: "message", id: "keep", parentId: "reply", timestamp: "", message: { role: "user", content: "keep", timestamp: Date.now() } },
		);
		const compactEvent = { reason: "manual", branchEntries: entries, signal: new AbortController().signal,
			preparation: { firstKeptEntryId: "keep", tokensBefore: 130, settings: { reserveTokens: 1000 }, fileOps: { read: new Set(), written: new Set(), edited: new Set() }, messagesToSummarize: [entries[0].message], turnPrefixMessages: [], isSplitTurn: false } };
		await capture();
		thinkingLevel = "low";
		assert.equal(await emit("session_before_compact", compactEvent), undefined, "changing session effort since the captured request fails the prefix check");
		assert.equal(optionsSeen.at(-1).reasoning, "low");
		assert.equal(payloads.length, 0, "strict mismatch sends no request");
		thinkingLevel = "high";
		assert.ok((await emit("session_before_compact", compactEvent)).compaction);
		assert.equal(payloads.at(-1).reasoning_effort, "high");
		assert.equal(optionsSeen.at(-1).reasoning, "high");
		assert.equal(optionsSeen.at(-1).cacheRetention, "long");

		// Older Pi: ordinary requests cannot receive the extension's retention override.
		delete ctx.modelRegistry.runtime;
		ctx.model = { ...model, promptCache: { short: 300, long: 3600 } };
		await emit("session_start");
		await capture();
		assert.ok((await emit("session_before_compact", compactEvent)).compaction);
		assert.equal(optionsSeen.at(-1).cacheRetention, "short");
		const lastTrace = JSON.parse(readFileSync(join(dir, "cached-compaction.jsonl"), "utf8").trim().split("\n").at(-1)!);
		assert.equal(lastTrace.cache.lifetimeSeconds, 300);
		await command("status");
		assert.match(notices.at(-1)!, /retention short/);
		ctx.modelRegistry.runtime = runtime;
		ctx.model = model;

		// Simulate completed compaction cleanup without rendering a card.
		await emit("session_start");
		ctx.model = { ...model, provider: "other" };
		await emit("model_select");
		assert.equal(await capture(), undefined);
		assert.equal(await emit("session_before_compact"), undefined);
		await command("status");
		assert.match(notices.at(-1)!, /enabled for this model: no/);
		ctx.model = model;
		await emit("model_select");
		await command("toggle");
		assert.equal(await emit("session_before_compact"), undefined);
		assert.equal(JSON.parse(readFileSync(join(dir, "settings.json"), "utf8")).cachedCompaction.models["local/org/model"].enabled, false);
		writeFileSync(join(dir, "settings.json"), "bad json");
		await command("on");
		assert.match(notices.at(-1)!, /Could not save/);
		assert.equal(await emit("session_before_compact"), undefined, "failed save leaves in-memory state off");
	} finally {
		await emit("session_shutdown");
		assert.equal(runtime.streamSimple, originalStream);
		assert.equal(process.env.PI_CACHE_RETENTION, undefined);
		if (previousDir === undefined) delete process.env.PI_CODING_AGENT_DIR;
		else process.env.PI_CODING_AGENT_DIR = previousDir;
		if (previousRetention === undefined) delete process.env.PI_CACHE_RETENTION;
		else process.env.PI_CACHE_RETENTION = previousRetention;
		if (previousMarker === undefined) delete process.env.PI_CACHED_COMPACTION_RETENTION;
		else process.env.PI_CACHED_COMPACTION_RETENTION = previousMarker;
		rmSync(dir, { recursive: true });
	}
});
