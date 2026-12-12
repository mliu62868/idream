import { execFile } from "node:child_process";
import { mkdtemp, mkdir, readFile, rm, writeFile } from "node:fs/promises";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import path from "node:path";
import { promisify } from "node:util";
import { expect, it } from "vitest";

const run = promisify(execFile);

it.each([
  { name: "explicit source with a separate Python environment", source: "correct", code: 0 },
  { name: "existing Python-under-Comfy layout", source: "absent", code: 0 },
  { name: "wrong explicit source despite a valid legacy Python layout", source: "wrong", code: 1 },
])("checks FP8 plugin in $name", async ({ source, code }) => {
  const directory = await mkdtemp(path.join(tmpdir(), "idream-fp8-preflight-"));
  const workflowDirectory = path.join(directory, "workflows");
  const comfyRoot = path.join(directory, "ComfyUI");
  const plugin = path.join(comfyRoot, "custom_nodes/ComfyUI-AppleSilicon-FP8/__init__.py");
  const server = createServer((request, response) => {
    response.setHeader("content-type", "application/json");
    const node = request.url?.split("/object_info/")[1];
    response.end(JSON.stringify(node
      ? { [node]: { input: { required: { unet_name: [["fixture.safetensors"]] } } } }
      : { system: {}, devices: [] }));
  });
  try {
    await mkdir(workflowDirectory);
    await mkdir(path.dirname(plugin), { recursive: true });
    await writeFile(plugin, "# fixture");
    await writeFile(path.join(workflowDirectory, "fp8.json"), JSON.stringify({
      workflowKey: "fp8-fixture", backendKind: "comfyui", capabilities: ["video"],
      apiPrompt: { loader: { class_type: "UNETLoader", inputs: { unet_name: "fixture.safetensors", weight_dtype: "fp8_e4m3fn" } } },
    }));
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    const address = server.address();
    if (!address || typeof address === "string") throw new Error("missing test listener");
    const endpoint = `http://127.0.0.1:${address.port}`;
    const result = await run("bun", [path.resolve(import.meta.dirname, "preflight.ts")], {
      timeout: 10_000,
      env: {
        ...process.env,
        GEN_IMAGE_PROVIDER: "mock", GEN_VIDEO_PROVIDER: "mock", GEN_WORKFLOW_DIR: workflowDirectory,
        COMFYUI_ROOT: source === "correct" ? comfyRoot : source === "wrong" ? path.join(directory, "wrong-source") : "",
        COMFYUI_VENV_PYTHON: path.join(source === "correct" ? path.join(directory, "separate-runtime") : comfyRoot, ".venv/bin/python3"),
        COMFYUI_IMAGE_API_URL: endpoint, COMFYUI_VIDEO_API_URL: endpoint, COMFYUI_H3_API_URL: endpoint,
        FFPROBE_BIN: "/usr/bin/true", FFMPEG_BIN: "/usr/bin/true",
      },
    }).then(
      (value) => ({ code: 0, stdout: value.stdout }),
      (error: { code: number; stdout: string }) => ({ code: error.code, stdout: error.stdout }),
    );
    expect(result.code).toBe(code);
    if (code === 1) expect(result.stdout).toContain("wrong-source/custom_nodes/ComfyUI-AppleSilicon-FP8/__init__.py is missing");
  } finally {
    server.closeAllConnections();
    await new Promise<void>((resolve) => server.close(() => resolve()));
    await rm(directory, { recursive: true, force: true });
  }
}, 15_000);

it.each([
  "redcraft-qw21t",
  "qwen-image-edit-img2img",
  "qwen-image-edit-multi-identity",
  "qwen-image-edit-multi-reference",
  "omni-qw21-turbo4",
])("attests the shared Omni assets for %s even when no other image workflow is installed", async (workflowKey) => {
  const directory = await mkdtemp(path.join(tmpdir(), "idream-qwen-preflight-"));
  const workflowDirectory = path.join(directory, "workflows");
  const modelRoot = path.join(directory, "models");
  const workflow = JSON.parse(await readFile(
    new URL(`../workflows/${workflowKey}.json`, import.meta.url), "utf8",
  ));
  const visibleFiles = Object.fromEntries(Object.values(workflow.apiPrompt).flatMap((value) => {
    const node = value as { inputs: Record<string, unknown> };
    return Object.entries(node.inputs)
      .filter(([key]) => ["unet_name", "clip_name", "vae_name", "lora_name"].includes(key))
      .map(([key, name]) => [key, [[name]]]);
  }));
  // Reproduce the gap: dropdowns list the right names, but the encoder file has
  // different bytes. No generation or real model load is needed to detect it.
  const server = createServer((request, response) => {
    response.setHeader("content-type", "application/json");
    const node = request.url?.split("/object_info/")[1];
    response.end(JSON.stringify(node
      ? { [node]: { input: { required: visibleFiles } } }
      : { system: {}, devices: [] }));
  });
  try {
    await mkdir(workflowDirectory);
    await mkdir(path.join(modelRoot, "text_encoders"), { recursive: true });
    await writeFile(path.join(workflowDirectory, "edit.json"), JSON.stringify(workflow));
    await writeFile(path.join(modelRoot, "text_encoders/qwen3vl_8b_int8_convrot.safetensors"), "wrong model bytes");
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    const address = server.address();
    if (!address || typeof address === "string") throw new Error("missing test listener");
    const endpoint = `http://127.0.0.1:${address.port}`;
    const result = await run("bun", [path.resolve(import.meta.dirname, "preflight.ts")], {
      timeout: 10_000,
      env: {
        ...process.env,
        GEN_IMAGE_PROVIDER: "backend",
        GEN_VIDEO_PROVIDER: "mock",
        GEN_WORKFLOW_DIR: workflowDirectory,
        COMFYUI_MODEL_ROOT: modelRoot,
        COMFYUI_IMAGE_API_URL: endpoint,
        COMFYUI_VIDEO_API_URL: endpoint,
        COMFYUI_H3_API_URL: endpoint,
        FFPROBE_BIN: "/usr/bin/true",
        FFMPEG_BIN: "/usr/bin/true",
      },
    }).then(
      (value) => ({ code: 0, stdout: value.stdout }),
      (error: { code: number; stdout: string }) => ({ code: error.code, stdout: error.stdout }),
    );
    expect(result.code).toBe(1);
    expect(result.stdout).toContain("qwen3vl_8b_int8_convrot.safetensors SHA-256");
    expect(result.stdout).toContain("chatrlabs_omni_qw21_step90000_int8_convrot.safetensors cannot be read");
    expect(result.stdout).toContain("chatrlabs-omni-turbo-8step-fp32.safetensors cannot be read");
    expect(result.stdout).toContain("chatrlabs-omni-turbo-4step-fp32.safetensors cannot be read");
    expect(result.stdout).not.toContain("fineview_qw21_turbo_fixed_int8");
    expect(result.stdout).toContain("texture_fix_vae_for_qwen_image_2.1_bf16.safetensors cannot be read");
    expect(result.stdout).toContain("5 pinned model bytes checked");
    expect(result.stdout).not.toContain("redqw21");
    expect(result.stdout).not.toContain("Qwen-Image-2.1-viggle");
    expect(result.stdout).not.toContain("vae/qwen_image_2.1_vae_bf16.safetensors");
  } finally {
    server.closeAllConnections();
    await new Promise<void>((resolve) => server.close(() => resolve()));
    await rm(directory, { recursive: true, force: true });
  }
}, 15_000);

it.each([
  { enableH3: undefined, code: 0 },
  { enableH3: "1", code: 1 },
])("requires the H3 runner only when it is opted in (COMFYUI_ENABLE_H3=$enableH3)", async ({ enableH3, code }) => {
  const directory = await mkdtemp(path.join(tmpdir(), "idream-h3-preflight-"));
  const workflowDirectory = path.join(directory, "workflows");
  const server = createServer((request, response) => {
    response.setHeader("content-type", "application/json");
    const node = request.url?.split("/object_info/")[1];
    response.end(JSON.stringify(node ? { [node]: { input: { required: {} } } } : { system: {}, devices: [] }));
  });
  try {
    await mkdir(workflowDirectory);
    // The real H3 descriptor must be skipped, not merely tolerated, while H3 is off.
    await writeFile(path.join(workflowDirectory, "minimax-h3-mystic-i2v.json"), await readFile(
      new URL("../workflows/minimax-h3-mystic-i2v.json", import.meta.url), "utf8",
    ));
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    const address = server.address();
    if (!address || typeof address === "string") throw new Error("missing test listener");
    const endpoint = `http://127.0.0.1:${address.port}`;
    const { COMFYUI_ENABLE_H3: _inherited, ...inheritedEnv } = process.env;
    const result = await run("bun", [path.resolve(import.meta.dirname, "preflight.ts")], {
      timeout: 10_000,
      env: {
        ...inheritedEnv,
        ...(enableH3 ? { COMFYUI_ENABLE_H3: enableH3 } : {}),
        GEN_IMAGE_PROVIDER: "mock", GEN_VIDEO_PROVIDER: "mock", GEN_WORKFLOW_DIR: workflowDirectory,
        COMFYUI_IMAGE_API_URL: endpoint, COMFYUI_VIDEO_API_URL: endpoint,
        // Nothing listens here: the retired H3 runner.
        COMFYUI_H3_API_URL: "http://127.0.0.1:9",
        FFPROBE_BIN: "/usr/bin/true", FFMPEG_BIN: "/usr/bin/true",
      },
    }).then(
      (value) => ({ code: 0, out: value.stdout + value.stderr }),
      (error: { code: number; stdout: string; stderr: string }) => ({ code: error.code, out: error.stdout + error.stderr }),
    );
    expect(result.code, result.out).toBe(code);
    if (code === 1) expect(result.out).toContain("cannot reach ComfyUI at http://127.0.0.1:9");
  } finally {
    server.closeAllConnections();
    await new Promise<void>((resolve) => server.close(() => resolve()));
    await rm(directory, { recursive: true, force: true });
  }
}, 15_000);
