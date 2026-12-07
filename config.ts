import { existsSync, mkdirSync, readFileSync, rmdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { CONFIG_DIR_NAME, getAgentDir } from "@earendil-works/pi-coding-agent";
import { isPlainObject } from "./cached-request.ts";

export interface ModelConfig {
	enabled: boolean;
}

const MODEL_DEFAULTS: ModelConfig = { enabled: true };
const DISABLED_MODEL: ModelConfig = { ...MODEL_DEFAULTS, enabled: false };

export interface CachedCompactionConfig {
	cacheRetention: "short" | "long";
	compactBeforeExpiry: boolean;
	minContextTokens: number;
	models: Record<string, ModelConfig>;
}

const DEFAULTS: CachedCompactionConfig = { cacheRetention: "long", compactBeforeExpiry: true, minContextTokens: 140_000, models: {} };

export const modelKey = (model: { provider: string; id: string }) => `${model.provider}/${model.id}`;
export function modelConfig(config: CachedCompactionConfig, model: { provider: string; id: string } | undefined): ModelConfig {
	return model ? config.models[modelKey(model)] ?? DISABLED_MODEL : DISABLED_MODEL;
}

function parseModels(raw: unknown, path: string): Record<string, ModelConfig> {
	if (!isPlainObject(raw)) throw new Error(`cachedCompaction.models in ${path} must be an object`);
	const models: Record<string, ModelConfig> = {};
	for (const [key, value] of Object.entries(raw)) {
		if (!/^[^/]+\/.+/.test(key) || !isPlainObject(value)) throw new Error(`cachedCompaction.models entries in ${path} must be provider/model objects`);
		const unknown = Object.keys(value).filter((name) => !Object.hasOwn(MODEL_DEFAULTS, name));
		if (unknown.length) throw new Error(`cachedCompaction.models[${key}] has unknown keys: ${unknown.join(", ")}`);
		const parsed = { ...MODEL_DEFAULTS, ...value };
		if (typeof parsed.enabled !== "boolean") throw new Error(`cachedCompaction.models[${key}].enabled must be a boolean`);
		models[key] = parsed as ModelConfig;
	}
	return models;
}

const settingsPath = () => join(getAgentDir(), "settings.json");

function readSettings(path: string): Record<string, unknown> {
	if (!existsSync(path)) return {};
	const text = readFileSync(path, "utf8");
	const settings: unknown = JSON.parse(text.charCodeAt(0) === 0xfeff ? text.slice(1) : text);
	if (!isPlainObject(settings)) throw new Error(`${path} must contain a settings object`);
	return settings;
}

function parseConfig(settings: Record<string, unknown>, path: string): CachedCompactionConfig {
	const raw: unknown = settings.cachedCompaction;
	if (raw === undefined) return DEFAULTS;
	if (!isPlainObject(raw)) throw new Error(`cachedCompaction in ${path} must be an object`);
	const unknown = Object.keys(raw).filter((key) => !Object.hasOwn(DEFAULTS, key));
	if (unknown.length > 0) throw new Error(`cachedCompaction in ${path} has unknown keys: ${unknown.join(", ")}`);
	const { cacheRetention = DEFAULTS.cacheRetention, compactBeforeExpiry = DEFAULTS.compactBeforeExpiry, minContextTokens = DEFAULTS.minContextTokens } = raw;
	if (cacheRetention !== "short" && cacheRetention !== "long") throw new Error(`cachedCompaction.cacheRetention in ${path} must be "short" or "long"`);
	if (typeof compactBeforeExpiry !== "boolean") throw new Error(`cachedCompaction.compactBeforeExpiry in ${path} must be true or false`);
	if (typeof minContextTokens !== "number" || !Number.isInteger(minContextTokens) || minContextTokens < 0) {
		throw new Error(`cachedCompaction.minContextTokens in ${path} must be a whole number of tokens`);
	}
	return { cacheRetention, compactBeforeExpiry, minContextTokens, models: parseModels(raw.models === undefined ? {} : raw.models, path) };
}

export function loadConfig(): CachedCompactionConfig {
	const path = settingsPath();
	return parseConfig(readSettings(path), path);
}

/** Read/merge/write under the same directory lock Pi uses, preserving unrelated settings. */
export function saveModelConfig(model: { provider: string; id: string }, update: (current: ModelConfig) => Partial<ModelConfig>): CachedCompactionConfig {
	const path = settingsPath();
	mkdirSync(getAgentDir(), { recursive: true });
	const lock = `${path}.lock`;
	try {
		mkdirSync(lock);
	} catch (error) {
		if ((error as NodeJS.ErrnoException).code === "EEXIST") throw new Error(`${path} is locked by another writer; retry after it finishes`);
		throw error;
	}
	try {
		const settings = readSettings(path);
		const current = parseConfig(settings, path);
		const raw = (settings.cachedCompaction ?? {}) as Record<string, unknown>;
		const models = (raw.models ?? {}) as Record<string, unknown>;
		const key = modelKey(model);
		settings.cachedCompaction = { ...raw, models: { ...models, [key]: { ...modelConfig(current, model), ...update(modelConfig(current, model)) } } };
		const next = parseConfig(settings, path);
		writeFileSync(path, `${JSON.stringify(settings, null, 2)}\n`);
		return next;
	} finally {
		rmdirSync(lock);
	}
}

export function autoCompactionEnabled(trustedProjectDir: string | undefined): boolean {
	const enabled = (path: string) => (readSettings(path).compaction as { enabled?: unknown } | undefined)?.enabled;
	const project = trustedProjectDir === undefined ? undefined : enabled(join(trustedProjectDir, CONFIG_DIR_NAME, "settings.json"));
	return (project ?? enabled(settingsPath())) !== false;
}
