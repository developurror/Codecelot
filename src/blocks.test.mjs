import { test } from "node:test";
import assert from "node:assert/strict";
import { parseBlocks } from "./blocks.ts";

const setupSfc = `<template><article @click="save">{{ title }}</article></template>
<script setup lang="ts">
import { computed, ref } from "vue";
const props = defineProps<{
  post: Post;
  count?: number;
}>();
const emit = defineEmits<{ (e: "save", id: number): void; (e: "close"): void }>();
const title = computed(() => props.post.title);
const likes = ref(0);
function save() { emit("save", props.post.id); }
</script>
<style>.card { color: red; }</style>`;

test("vue script setup: component, props, emits, computed, functions", () => {
  const blocks = parseBlocks(setupSfc, "client/src/components/PostCard.vue");
  const byName = Object.fromEntries(blocks.map((block) => [block.name, block]));
  assert.equal(byName.PostCard.kind, "data");
  assert.deepEqual(byName.PostCard.inputs, ["post", "count"]);
  assert.deepEqual(byName.PostCard.outputs, ["save", "close"]);
  assert.deepEqual(byName.props.inputs, ["post", "count"]);
  assert.deepEqual(byName.emit.outputs, ["save", "close"]);
  assert.equal(byName.title.kind, "function");
  assert.deepEqual(byName.title.outputs, ["value"]);
  assert.equal(byName.likes.kind, "data");
  assert.equal(byName.save.kind, "function");
  // Ranges are whole-file: slicing the SFC by a block range gives its code.
  for (const block of blocks) {
    assert.equal(setupSfc.slice(block.startOffset, block.endOffset), block.code, block.name);
  }
  // Editing the component block splices only the script content.
  const edited = setupSfc.slice(0, byName.PostCard.startOffset)
    + "\nconst replaced = true;\n"
    + setupSfc.slice(byName.PostCard.endOffset);
  assert.ok(edited.startsWith("<template>"));
  assert.ok(edited.includes("<style>.card"));
  assert.ok(edited.includes("const replaced = true;"));
});

test("vue macros: withDefaults, array/object forms, bare calls", () => {
  const sfc = `<template><p /></template>
<script setup>
const props = withDefaults(defineProps({ label: String, size: Number }), { size: 1 });
defineEmits(["open", "close"]);
</script>`;
  const blocks = parseBlocks(sfc, "Chip.vue");
  const byName = Object.fromEntries(blocks.map((block) => [block.name, block]));
  assert.deepEqual(byName.props.inputs, ["label", "size"]);
  assert.deepEqual(byName.emit.outputs, ["open", "close"]);
  assert.deepEqual(byName.Chip.inputs, ["label", "size"]);
  assert.deepEqual(byName.Chip.outputs, ["open", "close"]);
});

test("vue options api: props, emits, data, computed, methods, hooks", () => {
  const sfc = `<template><p>{{ count }}</p></template>
<script>
export default {
  name: "Counter",
  props: { start: Number },
  emits: { change: null },
  data() { return { count: 0 }; },
  computed: { doubled() { return this.count * 2; } },
  methods: { inc(step) { this.count += step; } },
  mounted() { this.inc(1); },
};
</script>`;
  const blocks = parseBlocks(sfc, "Counter.vue");
  const byName = Object.fromEntries(blocks.map((block) => [block.name, block]));
  assert.deepEqual(byName.Counter.inputs, ["start"]);
  assert.deepEqual(byName.Counter.outputs, ["change"]);
  assert.equal(byName.count.kind, "data");
  assert.equal(byName.doubled.kind, "function");
  assert.deepEqual(byName.inc.inputs, ["step"]);
  assert.equal(byName.mounted.kind, "function");
  for (const block of blocks) {
    assert.equal(sfc.slice(block.startOffset, block.endOffset), block.code, block.name);
  }
});

test("vue detection works without a file path; plain js unchanged", () => {
  assert.ok(parseBlocks(setupSfc).some((block) => block.name === "save"));
  const js = parseBlocks("export function greet(name) { return name; }");
  assert.deepEqual(js.map((block) => block.name), ["greet"]);
});
