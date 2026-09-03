import type { SubjectIdentityV1 } from "../../../../packages/contracts/src/subject-identity-v1.js";
import type { ConversationFollowUpTopic } from "../../../../packages/conversation/src/tsunagu-conversation.js";
import type { AnalysisStorePort } from "./analysis-store-port.js";

export const MAX_CONVERSATION_FOLLOW_UP_TOPICS = 5;

export interface ConversationFollowUpReader {
  fetchForSubject(
    subject: SubjectIdentityV1,
  ): Promise<readonly ConversationFollowUpTopic[]>;
}

const priorityRank = { high: 0, medium: 1, low: 2 } as const;

export class AnalysisFollowUpReader implements ConversationFollowUpReader {
  constructor(readonly store: AnalysisStorePort) {}

  async fetchForSubject(
    subject: SubjectIdentityV1,
  ): Promise<readonly ConversationFollowUpTopic[]> {
    const latest = await this.store.findLatest(
      subject.family_id,
      subject.person_id,
    );
    if (!latest) return [];

    return latest.analysis.nextCallTopics
      .map((item, index) => ({ item, index }))
      .sort((left, right) =>
        priorityRank[left.item.followUpPriority]
          - priorityRank[right.item.followUpPriority]
        || Number(right.item.required) - Number(left.item.required)
        || left.index - right.index
      )
      .slice(0, MAX_CONVERSATION_FOLLOW_UP_TOPICS)
      .map(({ item }) => ({
        topic: [...item.topic.trim()].slice(0, 200).join(""),
        reason: [...item.reason.trim()].slice(0, 300).join(""),
        priority: item.followUpPriority,
        required: item.required,
      }))
      .filter((item) => item.topic.length > 0 && item.reason.length > 0);
  }
}
