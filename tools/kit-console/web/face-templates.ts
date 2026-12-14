import type { FacePoseTag } from "../src/mqtt-protocol.js";

export type FaceTemplate = {
  store_epoch: number;
  template_id: number;
  user_id: string;
  pose_tag: FacePoseTag | null;
  display_name: string | null;
  enrolled_at: string | null;
};

export function groupTemplates(
  templates: readonly FaceTemplate[],
  epoch: number | undefined,
) {
  const registrations = new Map<string, FaceTemplate[]>();
  const legacy: FaceTemplate[] = [];
  const pending: FaceTemplate[] = [];
  const poses = new Set<FacePoseTag>();
  for (const template of templates) {
    const { user_id, store_epoch, enrolled_at, pose_tag } = template;
    if (store_epoch !== epoch) pending.push(template);
    else if (!pose_tag) legacy.push(template);
    else {
      poses.add(pose_tag);
      const key = JSON.stringify([user_id, store_epoch, enrolled_at]);
      const group = registrations.get(key);
      if (group) group.push(template);
      else registrations.set(key, [template]);
    }
  }
  return { registrations, legacy, pending, poseCount: poses.size };
}
