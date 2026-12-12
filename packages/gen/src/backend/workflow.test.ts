import { describe, it, expect } from "vitest";
import path from "node:path";
import { fileURLToPath } from "node:url";
import {
  assignWorkflowReferenceSlots,
  bindComfySlots,
  workflowDescriptorSchema,
  loadWorkflowDescriptors,
  workflowRunsWithoutReferences,
  type ComfyNode,
  type WorkflowReferenceRole,
} from "./workflow";

// Resolve packages/gen/workflows relative to this test file (not process.cwd()),
// so the test works regardless of which directory vitest is invoked from.
const WORKFLOWS_DIR = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  "../../workflows",
);

function expectConnectedGraph(graph: Record<string, ComfyNode>) {
  for (const [nodeId, node] of Object.entries(graph)) {
    for (const [input, value] of Object.entries(node.inputs)) {
      if (Array.isArray(value) && value.length === 2 && typeof value[0] === "string" && typeof value[1] === "number") {
        expect(graph[value[0]], `${nodeId}.${input} links to missing node ${value[0]}`).toBeDefined();
        expect(Number.isInteger(value[1]) && value[1] >= 0, `${nodeId}.${input} has an invalid output index`).toBe(true);
      }
    }
  }
}

// Pure-function tests (bindComfySlots/bindWorkflowArgs) and the onSkip-callback
// contract now live at packages/shared/src/gen/workflow.test.ts, alongside the
// hoisted SSoT (@idream/shared/gen-workflow). This file keeps only the test
// that reads gen's real on-disk workflows/ directory through the thin shell,
// since that fixture is gen-specific.
describe("loadWorkflowDescriptors (real files on disk)", () => {
  it("loads every on-disk descriptor and validates them against the schema", async () => {
    const descriptors = await loadWorkflowDescriptors(WORKFLOWS_DIR);
    expect(descriptors.length).toBeGreaterThan(0);
    for (const descriptor of descriptors) {
      expect(() => workflowDescriptorSchema.parse(descriptor)).not.toThrow();
    }
    const modelIds = descriptors.map((descriptor) => descriptor.modelId);
    expect(modelIds).toEqual(expect.arrayContaining([
      "redcraft-qw21t", "redcraft-image-edit", "redcraft-multi-identity", "redcraft-multi-reference",
    ]));
    expect(modelIds.some((modelId) => modelId.startsWith("redqw21"))).toBe(false);
    expect(modelIds.some((modelId) => /krea/i.test(modelId))).toBe(false);
  });

  it.each([
    "redcraft-qw21t",
    "qwen-image-edit-img2img",
    "qwen-image-edit-multi-reference",
    "qwen-image-edit-multi-identity",
  ])("shares the same Omni model, Turbo LoRA, encoder and VAE in %s", async (key) => {
    const descriptors = await loadWorkflowDescriptors(WORKFLOWS_DIR);
    const workflow = descriptors.find((descriptor) => descriptor.workflowKey === key);
    if (!workflow || workflow.backendKind !== "comfyui") throw new Error(`missing ${key}`);
    const nodes = Object.values(workflow.apiPrompt);
    expect(nodes.filter((node) => node.class_type === "UNETLoader")).toEqual([
      { class_type: "UNETLoader", inputs: { unet_name: "chatrlabs_omni_qw21_step90000_int8_convrot.safetensors", weight_dtype: "default" } },
    ]);
    expect(nodes.filter((node) => node.class_type === "IDreamFreshCLIPLoader")).toEqual([
      { class_type: "IDreamFreshCLIPLoader", inputs: { clip_name: "qwen3vl_8b_int8_convrot.safetensors", type: "qwen_image", device: "mps" } },
    ]);
    expect(nodes.filter((node) => node.class_type === "IDreamQwen21VAELoader")).toEqual([
      { class_type: "IDreamQwen21VAELoader", inputs: { vae_name: "texture_fix_vae_for_qwen_image_2.1_bf16.safetensors" } },
    ]);
    // The Turbo LoRA is merged into the resident BF16 weights, not a separate loader.
    expect(nodes.filter((node) => node.class_type === "IDreamQwen21ResidentWeights")).toEqual([
      { class_type: "IDreamQwen21ResidentWeights", inputs: { model: ["1", 0], lora_name: "chatrlabs-omni-turbo-8step-fp32.safetensors", lora_strength: 1 } },
    ]);
    expect(nodes.some((node) => /Lora|Adapter|TurboSigmas|SamplerCustomAdvanced/.test(node.class_type))).toBe(false);
    expectConnectedGraph(workflow.apiPrompt);
  });

  it.each([
    ["qwen-image-edit-img2img", ["3", 2]],
    ["qwen-image-edit-multi-reference", ["3", 2]],
    ["qwen-image-edit-multi-identity", ["9", 0]],
  ])("uses the resident eight-step Omni Turbo recipe while preserving the latent contract in %s", async (key, latent) => {
    const descriptors = await loadWorkflowDescriptors(WORKFLOWS_DIR);
    const workflow = descriptors.find((descriptor) => descriptor.workflowKey === key);
    if (!workflow || workflow.backendKind !== "comfyui") throw new Error(`missing ${key}`);
    const references = Object.fromEntries(workflow.inputs.filter((slot) => slot.type === "image").map((slot) => [slot.key, `${slot.key}.png`]));
    const graph = bindComfySlots(workflow, { prompt: "change shirt", width: 512, height: 640, seed: 4115733296, ...references });
    expect(graph["3"]).toMatchObject({ class_type: "IDreamQwen21TextEncode", inputs: { cfg: 1 } });
    expect(graph["1:resident"]).toEqual({ class_type: "IDreamQwen21ResidentWeights", inputs: { model: ["1", 0], lora_name: "chatrlabs-omni-turbo-8step-fp32.safetensors", lora_strength: 1 } });
    expect(graph["1:cache"]).toMatchObject({ class_type: "QwenImage21Cache", inputs: { model: ["1:resident", 0] } });
    expect(graph["1:shift"]).toEqual({ class_type: "ModelSamplingFlux", inputs: { model: ["1:cache", 0], max_shift: 0.6935483870967742, base_shift: 0.5, width: 1024, height: 1024 } });
    expect(graph["2"]).toEqual({ class_type: "KSampler", inputs: {
      model: ["1:shift", 0], positive: ["900:0", 0], negative: ["3", 1], latent_image: latent,
      seed: 4115733296, steps: 8, cfg: 1, sampler_name: "euler", scheduler: "simple", denoise: 1,
    } });
    expect(Object.values(graph).filter((node) => ["KSampler", "SamplerCustomAdvanced"].includes(node.class_type))).toHaveLength(1);
    expect(workflow.inputs.find((slot) => slot.key === "steps")?.default).toBe(8);
    expect(graph["900:0"]?.inputs).toEqual({ passthrough: ["3", 0], after: ["3", 1], release: ["4", 0] });
    expect(graph["9"]?.inputs).toMatchObject({ width: 512, height: 640 });
    expect(graph["10"]?.inputs).toEqual({ samples: ["2", 0], vae: ["5", 0] });
    expect(graph["11"]?.inputs.images).toEqual(["10", 0]);
    expectConnectedGraph(graph);
  });

  it("serves Omni text-to-image and one reference with the measured eight-step Turbo recipe and EasyCache", async () => {
    const descriptors = await loadWorkflowDescriptors(WORKFLOWS_DIR);
    const workflow = descriptors.find((d) => d.workflowKey === "redcraft-qw21t");
    if (!workflow || workflow.backendKind !== "comfyui") throw new Error("missing default Qwen workflow");
    expect(workflowRunsWithoutReferences(workflow)).toBe(true);
    expect(workflow.version).toBe(5);
    expect(workflow.inputs.find((slot) => slot.key === "steps")?.default).toBe(8);
    expect(workflow.identity.maxReferences).toBe(1);
    const referenceCases: Record<string, string>[] = [{}, { source_image: "adult-portrait.png" }];
    for (const references of referenceCases) {
      const graph = bindComfySlots(workflow, { prompt: "a blue jacket", seed: 123, width: 832, height: 1024, ...references });
      expect(graph["1"]?.inputs.unet_name).toBe("chatrlabs_omni_qw21_step90000_int8_convrot.safetensors");
      expect(graph["1:resident"]).toEqual({ class_type: "IDreamQwen21ResidentWeights", inputs: { model: ["1", 0], lora_name: "chatrlabs-omni-turbo-8step-fp32.safetensors", lora_strength: 1 } });
      expect(graph["4"]?.inputs.model).toEqual(["1:resident", 0]);
      expect(graph["3"]?.inputs.vae_name).toBe("texture_fix_vae_for_qwen_image_2.1_bf16.safetensors");
      expect(graph["2"]?.inputs.device).toBe("mps");
      expect(graph["4:shift"]).toEqual({ class_type: "ModelSamplingFlux", inputs: { model: ["4", 0], max_shift: 0.6935483870967742, base_shift: 0.5, width: 1024, height: 1024 } });
      // Step cache measured 2026-12-12 (docs/research/OMNI_VS_REDCRAFT_NSFW_AB_2026-12-11.md):
      // 0.2 skips 2-3 of 8 steps; 0.4 visibly degraded skin texture.
      expect(graph["4:easycache"]).toEqual({ class_type: "EasyCache", inputs: {
        model: ["4:shift", 0], reuse_threshold: 0.2, start_percent: 0.15, end_percent: 0.95, verbose: false,
      } });
      expect(graph["7"]).toEqual({ class_type: "KSampler", inputs: {
        model: ["4:easycache", 0], positive: ["900:0", 0], negative: ["5", 1],
        latent_image: ["6", 0], seed: 123, steps: 8, cfg: 1,
        sampler_name: "euler", scheduler: "simple", denoise: 1,
      } });
      expect(Object.values(graph).filter((node) => ["KSampler", "SamplerCustomAdvanced"].includes(node.class_type))).toHaveLength(1);
      expect(Object.values(graph).some((node) => node.class_type === "IDreamQwen21TurboSigmas")).toBe(false);
      expect(Object.values(graph).some((node) => /Lora|Adapter/.test(node.class_type))).toBe(false);
      // Optional input removal must not leave a required resize node or dangling link.
      expect(graph["5"]?.inputs["images.image_1"]).toEqual("source_image" in references ? ["10", 0] : undefined);
      expectConnectedGraph(graph);
    }
  });

  it("serves the text-only Omni fast preview with the merged four-step Turbo LoRA", async () => {
    const descriptors = await loadWorkflowDescriptors(WORKFLOWS_DIR);
    const workflow = descriptors.find((d) => d.workflowKey === "omni-qw21-turbo4");
    const standard = descriptors.find((d) => d.workflowKey === "redcraft-qw21t");
    if (!workflow || workflow.backendKind !== "comfyui" || standard?.backendKind !== "comfyui") throw new Error("missing Qwen workflows");
    expect(workflow.modelId).toBe("omni-qw21-turbo4");
    expect(workflow.version).toBe(1);
    expect(workflow.capabilities).toEqual(["textToImage", "stableSeed"]);
    expect(workflow.identity).toMatchObject({ mode: "none", maxReferences: 0 });
    expect(workflow.inputs.some((slot) => slot.type === "image")).toBe(false);
    expect(workflow.inputs.find((slot) => slot.key === "steps")?.default).toBe(4);
    const graph = bindComfySlots(workflow, { prompt: "a blue jacket", seed: 123, width: 832, height: 1024 });
    expect(graph["1:resident"]).toEqual({ class_type: "IDreamQwen21ResidentWeights", inputs: { model: ["1", 0], lora_name: "chatrlabs-omni-turbo-4step-fp32.safetensors", lora_strength: 1 } });
    expect(graph["7"]?.inputs.steps).toBe(4);
    expect(graph["5"]?.inputs["images.image_1"]).toBeUndefined();
    expectConnectedGraph(graph);
    // Only the LoRA, step count, output prefix and step cache differ from the standard
    // text route; four steps leave EasyCache nothing to skip.
    expect(Object.values(graph).some((node) => node.class_type === "EasyCache")).toBe(false);
    expect(graph["7"]?.inputs.model).toEqual(["4:shift", 0]);
    const standardGraph = bindComfySlots(standard, { prompt: "a blue jacket", seed: 123, width: 832, height: 1024 });
    const differing = Object.keys(standardGraph).filter((id) => JSON.stringify(standardGraph[id]) !== JSON.stringify(graph[id]));
    expect(differing.sort()).toEqual(["1:resident", "4:easycache", "7", "9"]);
  });

  it("loads the qwen-image-edit img2img descriptor and validates it against the schema", async () => {
    const descriptors = await loadWorkflowDescriptors(WORKFLOWS_DIR);
    const qwenEdit = descriptors.find((d) => d.workflowKey === "qwen-image-edit-img2img");
    expect(qwenEdit).toBeDefined();
    expect(() => workflowDescriptorSchema.parse(qwenEdit)).not.toThrow();
    expect(qwenEdit).toMatchObject({ modelId: "redcraft-image-edit", version: 7 });
    expect(qwenEdit?.negativePromptMode).toBe("positive_instruction");
    if (!qwenEdit || qwenEdit.backendKind !== "comfyui") {
      throw new Error("expected Qwen image edit ComfyUI descriptor");
    }
    expect(qwenEdit.apiPrompt["1"]?.class_type).toBe(
      "UNETLoader",
    );
    expect(qwenEdit.apiPrompt["4"]?.class_type).toBe(
      "IDreamFreshCLIPLoader",
    );
    expect(qwenEdit.apiPrompt["900:0"]?.inputs).toEqual({ passthrough: ["3", 0], after: ["3", 1], release: ["4", 0] });
    // Editing retains the resized source latent and native geometry; the
    // text-only default instead samples an empty latent of the requested size.
    expect(workflowRunsWithoutReferences(qwenEdit)).toBe(false);
    expect(qwenEdit.apiPrompt["3"]).toMatchObject({ class_type: "IDreamQwen21TextEncode", inputs: {
      cfg: 1, resolution: 0, "images.image_1": ["9", 0],
    } });
    expect(qwenEdit.apiPrompt["9"]?.inputs.image).toEqual(["8", 0]);
    expect(qwenEdit.apiPrompt["2"]?.inputs.latent_image).toEqual(["3", 2]);
    expect(bindComfySlots(qwenEdit, { prompt: "change shirt", source_image: "source.png", seed: 7 })["2"]?.inputs.seed).toBe(7);
    expect(assignWorkflowReferenceSlots(qwenEdit, []).ok).toBe(false);
    for (const role of ["identity_anchor", "identity_reference", "source_image"] as const) {
      expect(assignWorkflowReferenceSlots(qwenEdit, [role])).toMatchObject({
        ok: true, assignments: [{ slotKey: "source_image", referenceIndex: 0 }],
      });
    }
    expect(assignWorkflowReferenceSlots(qwenEdit, ["look_reference"]).ok).toBe(false);
  });

  it("loads the two-reference Qwen identity workflow with two required semantic graph slots", async () => {
    const descriptors = await loadWorkflowDescriptors(WORKFLOWS_DIR);
    const multiIdentity = descriptors.find(
      (descriptor) => descriptor.workflowKey === "qwen-image-edit-multi-identity",
    );
    expect(multiIdentity).toBeDefined();
    expect(() => workflowDescriptorSchema.parse(multiIdentity)).not.toThrow();
    expect(multiIdentity).toMatchObject({
      modelId: "redcraft-multi-identity",
      version: 8,
      identity: {
        mode: "multi_identity",
        maxReferences: 2,
        acceptedRoles: [
          "identity_anchor",
          "identity_reference",
          "look_reference",
        ],
        supportsLookReference: true,
        supportsSourceImageWithIdentity: false,
      },
    });
    if (!multiIdentity || multiIdentity.backendKind !== "comfyui") {
      throw new Error("expected Qwen multi-identity ComfyUI descriptor");
    }
    const imageSlots = multiIdentity.inputs.filter((input) => input.type === "image");
    expect(imageSlots).toEqual([
      expect.objectContaining({
        key: "identity_anchor",
        required: true,
        referenceRoles: ["identity_anchor"],
        target: { nodeId: "8", field: "image" },
      }),
      expect.objectContaining({
        key: "identity_reference",
        required: true,
        referenceRoles: ["identity_reference", "look_reference"],
        target: { nodeId: "12", field: "image" },
      }),
    ]);
    expect(multiIdentity.apiPrompt["3"]?.inputs).toMatchObject({
      resolution: 1024,
      "images.image_1": ["8", 0],
      "images.image_2": ["12", 0],
    });
    expect(multiIdentity.apiPrompt["900:0"]?.inputs).toEqual({ passthrough: ["3", 0], after: ["3", 1], release: ["4", 0] });

    const identityAndSource = descriptors.find(
      (descriptor) => descriptor.workflowKey === "qwen-image-edit-multi-reference",
    );
    expect(identityAndSource).toMatchObject({
      modelId: "redcraft-multi-reference",
      version: 9,
      identity: {
        mode: "multi_reference",
        maxReferences: 2,
        acceptedRoles: [
          "identity_anchor",
          "identity_reference",
          "source_image",
        ],
        supportsLookReference: false,
        supportsSourceImageWithIdentity: true,
      },
    });
    if (!identityAndSource || identityAndSource.backendKind !== "comfyui") {
      throw new Error("expected Qwen identity-plus-source ComfyUI descriptor");
    }
    expect(
      identityAndSource.inputs.filter((input) => input.type === "image"),
    ).toEqual([
      expect.objectContaining({
        key: "identity_image",
        referenceRoles: ["identity_anchor", "identity_reference"],
        target: { nodeId: "8", field: "image" },
      }),
      expect.objectContaining({
        key: "source_image",
        referenceRoles: ["source_image"],
        target: { nodeId: "12", field: "image" },
      }),
    ]);
    expect(identityAndSource.apiPrompt["3"]?.inputs).toMatchObject({
      resolution: 0,
      "images.image_1": ["9", 0],
      "images.image_2": ["8:scale", 0],
    });
    expect(identityAndSource.apiPrompt["8:scale"]).toEqual({
      class_type: "ImageScaleToTotalPixels",
      inputs: { image: ["8", 0], upscale_method: "lanczos", megapixels: 1, resolution_steps: 32 },
    });
    expect(identityAndSource.apiPrompt["9"]?.inputs.image).toEqual(["12", 0]);
    expect(identityAndSource.apiPrompt["2"]?.inputs.latent_image).toEqual(["3", 2]);
    expect(identityAndSource.apiPrompt["900:0"]?.inputs).toEqual({ passthrough: ["3", 0], after: ["3", 1], release: ["4", 0] });
  });

  it.each([
    {
      workflowKey: "qwen-image-edit-multi-identity",
      supportingRole: "identity_reference",
      primaryRole: "identity_anchor",
      primarySlot: "identity_anchor",
      supportingSlot: "identity_reference",
    },
    {
      workflowKey: "qwen-image-edit-multi-identity",
      supportingRole: "look_reference",
      primaryRole: "identity_anchor",
      primarySlot: "identity_anchor",
      supportingSlot: "identity_reference",
    },
    {
      workflowKey: "qwen-image-edit-multi-reference",
      supportingRole: "source_image",
      primaryRole: "identity_anchor",
      primarySlot: "identity_image",
      supportingSlot: "source_image",
    },
    {
      workflowKey: "qwen-image-edit-multi-reference",
      supportingRole: "source_image",
      primaryRole: "identity_reference",
      primarySlot: "identity_image",
      supportingSlot: "source_image",
    },
  ] as const)("assigns $primaryRole and $supportingRole by role in $workflowKey, regardless of upload order", async (contract) => {
    const descriptors = await loadWorkflowDescriptors(WORKFLOWS_DIR);
    const workflow = descriptors.find((descriptor) => descriptor.workflowKey === contract.workflowKey);
    if (!workflow || workflow.backendKind !== "comfyui") throw new Error(`missing ${contract.workflowKey}`);
    expect(workflowRunsWithoutReferences(workflow)).toBe(false);
    for (const roles of [
      [contract.primaryRole, contract.supportingRole],
      [contract.supportingRole, contract.primaryRole],
    ]) {
      const assignment = assignWorkflowReferenceSlots(workflow, roles);
      expect(assignment).toMatchObject({ ok: true, minReferences: 2, maxReferences: 2 });
      if (!assignment.ok) throw new Error("semantic references must bind");
      expect(assignment.assignments).toEqual(expect.arrayContaining([
        { slotKey: contract.primarySlot, referenceIndex: roles.indexOf(contract.primaryRole) },
        { slotKey: contract.supportingSlot, referenceIndex: roles.indexOf(contract.supportingRole) },
      ]));
      expect(assignment.assignments).toHaveLength(2);
    }
    const unsupported: WorkflowReferenceRole = contract.workflowKey === "qwen-image-edit-multi-identity"
      ? "source_image" : "look_reference";
    for (const invalid of [[], [contract.primaryRole], [contract.supportingRole, contract.supportingRole], [contract.primaryRole, unsupported]]) {
      expect(assignWorkflowReferenceSlots(workflow, invalid).ok).toBe(false);
    }
  });

  it("loads the opt-in Draw Things Pornmaster descriptor", async () => {
    const descriptors = await loadWorkflowDescriptors(WORKFLOWS_DIR);
    const drawThings = descriptors.find((d) => d.modelId === "pornmaster-zimage-drawthings");
    expect(drawThings).toBeDefined();
    expect(drawThings?.backendKind).toBe("drawthings");
  });

  it("loads RedGraft LTX 2.5 as an explicit five-second I2V workflow", async () => {
    const descriptors = await loadWorkflowDescriptors(WORKFLOWS_DIR);
    const redGraft = descriptors.find(
      (descriptor) => descriptor.workflowKey === "redgraft-ltx25-i2v",
    );

    expect(() => workflowDescriptorSchema.parse(redGraft)).not.toThrow();
    expect(redGraft).toMatchObject({
      modelId: "redgraft-ltx25-fast2k-int8-convrot",
      backendKind: "comfyui",
      version: 5,
      capabilities: [
        "video",
        "img2video",
        "referenceImages",
        "stableSeed",
        "audio",
      ],
      identity: {
        mode: "single_reference",
        maxReferences: 1,
        acceptedRoles: ["source_image"],
      },
    });
    if (!redGraft || redGraft.backendKind !== "comfyui") {
      throw new Error("expected RedGraft LTX 2.5 ComfyUI descriptor");
    }
    expect(redGraft.apiPrompt["320:335"]).toMatchObject({
      class_type: "IDreamGemma4MLXCLIPLoader",
      inputs: { clip_name: "gemma4-12b-ltx-v1-mlx-q8.safetensors" },
    });
    expect(redGraft.apiPrompt["900:3"]?.inputs).toMatchObject({
      after: ["900:1", 0], release: ["320:335", 0],
    });
    expect(redGraft.apiPrompt["320:333"]?.inputs).toMatchObject({
      unet_name: "redgraftLTX25Fast2K_ltx25RedgraftNSFW.safetensors",
      weight_dtype: "default",
    });
    expect(redGraft.apiPrompt["900:4"]).toMatchObject({
      class_type: "IDreamMPSGraphAttention",
      inputs: { model: ["320:333", 0], compute_precision: "bf16" },
    });
    for (const id of ["320:282", "320:314"]) {
      expect(redGraft.apiPrompt[id]?.inputs.model).toEqual(["900:4", 0]);
    }
    expect(redGraft.apiPrompt["75"]?.inputs).toMatchObject({
      filename_prefix: "idream-redgraft-ltx25",
    });
    expect(redGraft.inputs).toContainEqual(
      expect.objectContaining({
        key: "negative",
        target: { nodeId: "900:0", field: "text" },
      }),
    );
  });

  it("keeps MiniMax H3 exact on its dedicated production runner", async () => {
    const descriptors = await loadWorkflowDescriptors(WORKFLOWS_DIR);
    const h3 = descriptors.find(
      (descriptor) => descriptor.workflowKey === "minimax-h3-mystic-i2v",
    );

    expect(h3).toMatchObject({ version: 5 });
    if (!h3 || h3.backendKind !== "comfyui") {
      throw new Error("expected MiniMax H3 ComfyUI descriptor");
    }
    expect(h3.apiPrompt["17"]).toMatchObject({
      class_type: "LoraLoaderModelOnly",
      inputs: { model: ["1", 0], lora_name: "MysticXXX_MMH3-V5.safetensors", strength_model: 1 },
    });
    expect(h3.apiPrompt["18"]).toMatchObject({
      class_type: "LoraLoaderModelOnly",
      inputs: { model: ["17", 0], lora_name: "minimax_h3_fl2v_turbo_8step_v1.0_comfyui_bf16.safetensors", strength_model: 1 },
    });
    expect(h3.apiPrompt["2"]?.inputs.model).toEqual(["18", 0]);
  });



});
