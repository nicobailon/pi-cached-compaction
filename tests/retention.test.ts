import assert from "node:assert/strict";
import test from "node:test";
import type { Api, Model, ModelsSimpleStreamOptions } from "@earendil-works/pi-ai";
import { bindRetention, clearLegacyRetention, effectiveRetention } from "../retention.ts";

const local = { provider: "local", id: "model" } as Model<Api>;
const other = { provider: "other", id: "model" } as Model<Api>;

test("retention is scoped to the enabled model and owning session; explicit options and other sessions are untouched", () => {
	const runtime = {
		streamSimple(_model: Model<Api>, _context: unknown, options?: ModelsSimpleStreamOptions) { return options; },
	};
	const original = runtime.streamSimple;
	let enabled = true;
	const unbind = bindRetention({ runtime }, {
		sessionId: () => "a",
		retention: (model) => enabled && model.provider === "local" ? "long" : undefined,
	});
	assert.ok(unbind);
	const options = { sessionId: "a" };
	assert.deepEqual(runtime.streamSimple(local, {}, options), { sessionId: "a", cacheRetention: "long" });
	assert.equal(runtime.streamSimple(other, {}, options), options);
	const unrelated = { sessionId: "b" };
	assert.equal(runtime.streamSimple(local, {}, unrelated), unrelated);
	assert.equal(runtime.streamSimple(local, {}), undefined);
	const explicit = { sessionId: "a", cacheRetention: "none" as const };
	assert.equal(runtime.streamSimple(local, {}, explicit), explicit);
	enabled = false;
	assert.equal(runtime.streamSimple(local, {}, options), options);
	const unbindB = bindRetention({ runtime }, { sessionId: () => "b", retention: () => "short" });
	assert.ok(unbindB);
	unbind();
	assert.notEqual(runtime.streamSimple, original);
	assert.deepEqual(runtime.streamSimple(local, {}, unrelated), { sessionId: "b", cacheRetention: "short" });
	unbindB();
	assert.equal(runtime.streamSimple, original);
	unbindB();
	assert.equal(bindRetention({}, { sessionId: () => "a", retention: () => "long" }), undefined);
});

test("reload clears only the legacy extension-owned override", () => {
	const original = process.env.PI_CACHE_RETENTION;
	const originalMarker = process.env.PI_CACHED_COMPACTION_RETENTION;
	try {
		for (const [value, marker, expected] of [
			["long", "long", undefined],
			["short", "long", "short"],
			["none", "long", "none"],
			["long", undefined, "long"],
			[undefined, "long", undefined],
		]) {
			if (value === undefined) delete process.env.PI_CACHE_RETENTION;
			else process.env.PI_CACHE_RETENTION = value;
			if (marker === undefined) delete process.env.PI_CACHED_COMPACTION_RETENTION;
			else process.env.PI_CACHED_COMPACTION_RETENTION = marker;
			clearLegacyRetention();
			assert.equal(process.env.PI_CACHE_RETENTION, expected);
			assert.equal(process.env.PI_CACHED_COMPACTION_RETENTION, undefined);
			clearLegacyRetention();
			assert.equal(process.env.PI_CACHE_RETENTION, expected, "cleanup is idempotent");
		}
	} finally {
		if (original === undefined) delete process.env.PI_CACHE_RETENTION;
		else process.env.PI_CACHE_RETENTION = original;
		if (originalMarker === undefined) delete process.env.PI_CACHED_COMPACTION_RETENTION;
		else process.env.PI_CACHED_COMPACTION_RETENTION = originalMarker;
	}
});

test("retention selection does not mutate PI_CACHE_RETENTION", () => {
	const original = process.env.PI_CACHE_RETENTION;
	try {
		delete process.env.PI_CACHE_RETENTION;
		assert.equal(effectiveRetention(true, true), "long");
		assert.equal(effectiveRetention(true, false), "short");
		assert.equal(effectiveRetention(false, true), "short");
		assert.equal(process.env.PI_CACHE_RETENTION, undefined);
		for (const value of ["long", "short", "none"] as const) {
			process.env.PI_CACHE_RETENTION = value;
			assert.equal(effectiveRetention(false, false), value);
			assert.equal(process.env.PI_CACHE_RETENTION, value);
		}
	} finally {
		if (original === undefined) delete process.env.PI_CACHE_RETENTION;
		else process.env.PI_CACHE_RETENTION = original;
	}
});
