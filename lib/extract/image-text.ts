import { z } from "zod";
import type { InputFile, PipelineDeps } from "@/lib/pipeline/types";
import { loadPrompt } from "@/lib/prompts/load";
import { Result, err, ok } from "@/lib/utils/result";

export const ImageTextSchema = z.object({
  text: z.string().describe("Everything a student could learn from the picture, as plain sentences; empty when has_content is false"),
  has_content: z.boolean().describe("False when the picture is blank, decorative or has nothing to study"),
});
export type ImageText = z.infer<typeof ImageTextSchema>;

export const VISION_MIMES: ReadonlySet<string> = new Set(["image/png", "image/jpeg", "image/gif", "image/webp"]);

/** Transcribes one picture with the vision model (role `extract`, prompt `image-text.v1`). */
export async function transcribeImage(file: InputFile, deps: PipelineDeps): Promise<Result<ImageText>> {
  if (!VISION_MIMES.has(file.mime)) return err(`${file.name}: pictures of type ${file.mime} cannot be read yet; use PNG, JPEG, GIF or WebP`, 415);
  const prompt = await loadPrompt("image-text");
  const { model, temperature } = deps.models.extract;
  const result = await deps.llm.structured({
    role: "extract",
    model,
    temperature,
    system: prompt.text,
    user: [{ type: "image", data_url: `data:${file.mime};base64,${Buffer.from(file.bytes).toString("base64")}` }],
    schema: ImageTextSchema,
    schema_name: "image_text",
    prompt_version: prompt.version,
  });
  if (result.error !== null) return err(`Could not read the picture ${file.name}: ${result.error}`, result.status);
  const { text, has_content } = result.data.value;
  return ok(has_content ? { text: text.trim(), has_content } : { text: "", has_content });
}
