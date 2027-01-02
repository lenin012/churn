// `churn guide [topic]`: how Churn works, for a driver that the churn-driver skill does not answer.
import { pages, topics } from "./driver-guide-pages.ts";

/** The index, or one page, with no newline at the end. */
export async function guideText(topic: string | undefined): Promise<string> {
  if (topic === undefined) {
    return ["Churn guide. Read one page with: churn guide <topic>", ...topics.map(({ topic, when }) => `- ${topic}: ${when}`)]
      .join("\n");
  }
  // The input is not echoed: it may be a model's text, and what is printed here is read by a model.
  if (!Object.hasOwn(pages, topic)) {
    throw new Error(`unknown topic; the topics are ${topics.map((entry) => entry.topic).join(", ")}`);
  }
  return pages[topic]!;
}

export async function guideCommand(topic: string | undefined, repo?: string): Promise<void> {
  // A read must not make Git fetch what a partial clone lacks.
  process.env.GIT_NO_LAZY_FETCH = "1";
  console.log(await guideText(topic));
}
