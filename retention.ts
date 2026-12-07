import type { Api, Model, ModelsSimpleStreamOptions } from "@earendil-works/pi-ai";

/** Release v0.2.0's process-wide override on reload, but preserve external settings. */
export function clearLegacyRetention(): void {
	const marker = process.env.PI_CACHED_COMPACTION_RETENTION;
	if (marker === undefined) return;
	if (process.env.PI_CACHE_RETENTION === marker) delete process.env.PI_CACHE_RETENTION;
	delete process.env.PI_CACHED_COMPACTION_RETENTION;
}

/** Read-only selection: other models/sessions must remain untouched. */
export function effectiveRetention(preferLong: boolean, interactive: boolean): "short" | "long" | "none" {
	const external = process.env.PI_CACHE_RETENTION;
	if (external !== undefined) return external === "long" ? "long" : external === "none" ? "none" : "short";
	return preferLong && interactive ? "long" : "short";
}

type Stream = (model: Model<Api>, context: unknown, options?: ModelsSimpleStreamOptions) => unknown;
interface Runtime { streamSimple: Stream }
interface Binding {
	sessionId: () => string;
	retention: (model: Model<Api>) => ReturnType<typeof effectiveRetention> | undefined;
}
interface Hook { original: Stream; wrapped: Stream; bindings: Set<Binding> }
const hooks = new WeakMap<Runtime, Hook>();

/**
 * Pi currently has no stream-options event. Its registry facade delegates ordinary and
 * nested requests to this runtime. Feature-detect the private runtime and leave older
 * versions alone if unavailable. Bind only requests bearing this session's ID.
 */
export function bindRetention(registry: unknown, binding: Binding): (() => void) | undefined {
	const runtime = (registry as { runtime?: Runtime } | undefined)?.runtime;
	if (!runtime || typeof runtime.streamSimple !== "function") return undefined;
	let hook = hooks.get(runtime);
	if (!hook) {
		const original = runtime.streamSimple;
		const bindings = new Set<Binding>();
		const wrapped: Stream = function (this: unknown, model, context, options) {
			if (options?.cacheRetention === undefined && options?.sessionId) {
				for (const entry of bindings) {
					if (options.sessionId !== entry.sessionId()) continue;
					const retention = entry.retention(model);
					if (retention !== undefined) return original.call(this, model, context, { ...options, cacheRetention: retention });
				}
			}
			return original.call(this, model, context, options);
		};
		hook = { original, wrapped, bindings };
		hooks.set(runtime, hook);
		runtime.streamSimple = wrapped;
	}
	hook.bindings.add(binding);
	let detached = false;
	return () => {
		if (detached) return;
		detached = true;
		hook.bindings.delete(binding);
		if (!hook.bindings.size) {
			// Do not overwrite another extension's wrapper installed after ours.
			if (runtime.streamSimple === hook.wrapped) runtime.streamSimple = hook.original;
			if (hooks.get(runtime) === hook) hooks.delete(runtime);
		}
	};
}
