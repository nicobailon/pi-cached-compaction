import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { autoCompactionEnabled, loadConfig, modelConfig, saveModelConfig } from "../config.ts";

test("settings: compacting before expiry is on by default, a byte-order mark is allowed, unknown keys fail, and Pi's compaction switch is read project over global", () => {
	const dir = mkdtempSync(join(tmpdir(), "pcc-config-"));
	const settings = join(dir, "settings.json");
	const project = join(dir, "project");
	process.env.PI_CODING_AGENT_DIR = dir;
	try {
		assert.equal(loadConfig().compactBeforeExpiry, true);
		assert.equal(modelConfig(loadConfig(), { provider: "local", id: "model" }).enabled, false);
		writeFileSync(settings, String.fromCharCode(0xfeff) + JSON.stringify({ cachedCompaction: { compactBeforeExpiry: false }, compaction: { enabled: false } }));
		assert.equal(loadConfig().compactBeforeExpiry, false);
		assert.equal(autoCompactionEnabled(undefined), false);
		writeFileSync(settings, JSON.stringify({ cachedCompaction: { compactBeforeExpiryy: true } }));
		assert.throws(loadConfig, /unknown keys: compactBeforeExpiryy/);
		assert.equal(autoCompactionEnabled(undefined), true);
		mkdirSync(join(project, ".pi"), { recursive: true });
		writeFileSync(join(project, ".pi", "settings.json"), JSON.stringify({ compaction: { enabled: false } }));
		assert.equal(autoCompactionEnabled(project), false);
		writeFileSync(settings, JSON.stringify({ compaction: { enabled: false } }));
		writeFileSync(join(project, ".pi", "settings.json"), JSON.stringify({ compaction: { enabled: true } }));
		assert.equal(autoCompactionEnabled(project), true);
	} finally {
		delete process.env.PI_CODING_AGENT_DIR;
		rmSync(dir, { recursive: true });
	}
});

test("per-model opt-in is exact, persisted, and preserves unrelated settings and other models", () => {
	const dir = mkdtempSync(join(tmpdir(), "pcc-model-config-"));
	const previous = process.env.PI_CODING_AGENT_DIR;
	process.env.PI_CODING_AGENT_DIR = dir;
	const path = join(dir, "settings.json");
	const model = { provider: "local", id: "org/model" };
	try {
		writeFileSync(path, JSON.stringify({ theme: "dark", cachedCompaction: { compactBeforeExpiry: false, models: { "other/model": {} } } }));
		assert.equal(modelConfig(loadConfig(), model).enabled, false);
		assert.equal(modelConfig(loadConfig(), { provider: "other", id: "model" }).enabled, true);
		let config = saveModelConfig(model, (current) => ({ enabled: !current.enabled }));
		assert.equal(modelConfig(config, model).enabled, true);
		assert.deepEqual(modelConfig(loadConfig(), model), { enabled: true });
		assert.equal(modelConfig(config, { ...model, provider: "different" }).enabled, false);
		assert.equal(modelConfig(config, { ...model, id: "org/Model" }).enabled, false);
		config = saveModelConfig(model, (current) => ({ enabled: !current.enabled }));
		assert.equal(modelConfig(config, model).enabled, false);
		assert.deepEqual(modelConfig(loadConfig(), model), { enabled: false });
		const saved = JSON.parse(readFileSync(path, "utf8"));
		assert.equal(saved.theme, "dark");
		assert.deepEqual(saved.cachedCompaction.models["other/model"], {});
		assert.equal(saved.cachedCompaction.compactBeforeExpiry, false);
		mkdirSync(`${path}.lock`);
		assert.throws(() => saveModelConfig(model, () => ({ enabled: true })), /locked/);
		assert.equal(modelConfig(loadConfig(), model).enabled, false);
		rmSync(`${path}.lock`, { recursive: true });
		for (const models of [null, [], { local: {} }, { "local/model": true }, { "local/model": { enabled: "yes" } }, { "local/model": { summaryThinking: "low" } }, { "local/model": { typo: true } }, { "local/model": { reasoningEffortCacheNeutral: true } }]) {
			writeFileSync(path, JSON.stringify({ cachedCompaction: { models } }));
			assert.throws(loadConfig);
			assert.throws(() => saveModelConfig(model, () => ({ enabled: true })));
		}
	} finally {
		if (previous === undefined) delete process.env.PI_CODING_AGENT_DIR;
		else process.env.PI_CODING_AGENT_DIR = previous;
		rmSync(dir, { recursive: true });
	}
});
