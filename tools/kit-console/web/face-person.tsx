import type { FacePoseTag } from "../src/mqtt-protocol.js";
import { sampleTime } from "./api.js";
import {
  activeStatuses,
  errorLabels,
  poseLabels,
  shortId,
  statusLabels,
  type FaceCommand,
  type KitUser,
} from "./face-labels.js";
import type { FaceTemplate, groupTemplates } from "./face-templates.js";
import { Alert, Badge, Button, Card, CardHead, Sub, cx } from "./ui.js";

export type Person = {
  id: string;
  name: string;
  user?: KitUser;
  templates: FaceTemplate[];
} & ReturnType<typeof groupTemplates>;

const poses = Object.entries(poseLabels) as [FacePoseTag, string][];
const turns: Record<FacePoseTag, [number, number]> = {
  front: [0, 0],
  left: [-9, 0],
  right: [9, 0],
  up: [0, -8],
  down: [0, 8],
};

function Head({ pose, className }: { pose: FacePoseTag; className: string }) {
  const [x, y] = turns[pose];
  return (
    <svg
      aria-hidden="true"
      viewBox="0 0 64 64"
      fill="none"
      stroke="currentColor"
      strokeWidth="2"
      strokeLinecap="round"
      className={cx("shrink-0", className)}
    >
      <ellipse cx="32" cy="32" rx="19" ry="24" />
      <path
        d={`M${24 + x} ${27 + y}v2M${40 + x} ${27 + y}v2M${32 + x} ${31 + y}v5M${27 + x} ${43 + y * 0.7}h10`}
      />
    </svg>
  );
}

export function PoseRow() {
  return (
    <ol aria-label="Thứ tự 5 góc chụp" className="flex gap-1.5">
      {poses.map(([pose, label]) => (
        <li key={pose} className="flex min-w-0 flex-1 flex-col items-center text-sm font-semibold">
          <Head pose={pose} className="size-12" />
          {label}
        </li>
      ))}
    </ol>
  );
}

export const PoseBadge = ({ count }: { count: number }) => (
  <Badge tone={count === 5 ? "ok" : "alert"}>
    {count === 5 ? "Đủ 5 góc" : count === 0 ? "Chưa có góc" : `Thiếu ${5 - count} góc`}
  </Badge>
);

const progressTones: Partial<Record<FaceCommand["status"], "warn" | "error" | "success">> = {
  unconfirmed: "warn",
  timed_out: "warn",
  failed: "error",
  completed: "success",
};
export function EnrollProgress({ command, name }: { command: FaceCommand; name?: string }) {
  const multi = command.enroll_mode === "multi_5";
  const note = (
    <Alert
      tone={progressTones[command.status] ?? "info"}
      title={`Đăng ký khuôn mặt${name ? ` cho ${name}` : ""}: ${statusLabels[command.status].toLowerCase()}`}
    >
      {command.error_code && (
        <>
          {errorLabels.get(command.error_code) ?? "Kit trả về lỗi."}{" "}
          <code className="font-mono text-xs">{command.error_code}</code>
        </>
      )}
    </Alert>
  );
  if (!activeStatuses.has(command.status)) return note;
  return (
    <Card className="flex flex-col gap-4">
      {note}
      <p>
        {multi
          ? "Nhìn thẳng vào camera tới khi màn hình kit báo tốt, nhấn ngắn nút BOOT một lần rồi xoay đầu theo mũi tên."
          : "Nhìn vào camera, căn khoảng cách theo màn hình kit rồi nhấn ngắn nút BOOT và giữ yên 3 giây."}
      </p>
      {multi && <PoseRow />}
    </Card>
  );
}

export function PersonCard({
  person,
  sample,
  canEnroll,
  canDelete,
  onEnroll,
  onDelete,
  onCopied,
}: {
  person: Person;
  sample: (template: FaceTemplate) => { waiting: string; canDelete: boolean };
  canEnroll: boolean;
  canDelete: boolean;
  onEnroll: (user: KitUser) => void;
  onDelete: (template?: FaceTemplate) => void;
  onCopied: (ok: boolean) => void;
}) {
  const { id, name, user, templates, registrations, legacy, pending, poseCount } = person;
  const count = templates.length - pending.length;
  const row = "flex min-h-15 items-center gap-3.5 border-t border-line first:border-0";

  function renderSample(template: FaceTemplate) {
    const pose = template.pose_tag && poseLabels[template.pose_tag].toLowerCase();
    const state = sample(template);
    return (
      <li key={`${template.store_epoch}-${template.template_id}`} className={row}>
        {template.pose_tag && <Head pose={template.pose_tag} className="size-11" />}
        <div className="min-w-0 flex-1">
          <span className="font-semibold">{pose ? `Góc ${pose}` : "Mẫu cũ (chưa gắn góc)"}</span>
          <Sub>
            Mẫu #{template.template_id}
            {(!pose || state.waiting) && `, epoch ${template.store_epoch}`}
            {!pose && `, ghi lúc ${sampleTime(template.enrolled_at)}`}
          </Sub>
          {state.waiting && <Badge tone="alert">{state.waiting}</Badge>}
        </div>
        <button
          type="button"
          className="min-h-11 px-1.5 font-semibold text-bad hover:underline disabled:cursor-not-allowed disabled:text-control disabled:no-underline"
          disabled={!state.canDelete}
          aria-label={`Xóa mẫu ${pose ? "góc " + pose : "cũ #" + template.template_id} của ${name}`}
          onClick={() => onDelete(template)}
        >
          Xóa
        </button>
      </li>
    );
  }

  return (
    <Card aria-label={`Mẫu khuôn mặt của ${name}`}>
      <CardHead title={name} sub={<span title={id}>{shortId(id)}, {templates.length} mẫu</span>} />
      {!templates.length && <p className="text-muted">Chưa lưu mẫu khuôn mặt.</p>}
      {Array.from(registrations, ([key, group]) => (
        <div key={key} className="mb-3">
          <h3 className="text-sm text-muted">Đăng ký lúc {sampleTime(group[0]!.enrolled_at)}</h3>
          <ul>
            {poses.map(([pose, label]) => {
              const matches = group.filter((t) => t.pose_tag === pose);
              return matches.length ? (
                matches.map(renderSample)
              ) : (
                <li key={pose} className={row}>
                  <Head pose={pose} className="size-11 text-control" />
                  <span className="font-semibold text-alert-deep">Góc {label.toLowerCase()}: còn thiếu</span>
                </li>
              );
            })}
          </ul>
        </div>
      ))}
      {legacy.length + pending.length > 0 && (
        <ul className="mb-3">{[...legacy, ...pending].map(renderSample)}</ul>
      )}
      {user && count > 0 && poseCount < 5 && (
        <p className="text-sm text-muted">Để đủ 5 góc, xóa toàn bộ mẫu rồi đăng ký lại.</p>
      )}
      <div className="mt-4 flex flex-wrap gap-2.5 max-md:*:w-full">
        {user && (
          <Button variant="primary" disabled={!canEnroll || user.status !== "active"} onClick={() => onEnroll(user)}>
            Đăng ký khuôn mặt
          </Button>
        )}
        {user && user.template_count > 0 && count > 0 && (
          <Button variant="danger" disabled={!canDelete} onClick={() => onDelete()}>
            Xóa toàn bộ mẫu
          </Button>
        )}
        {window.isSecureContext && navigator.clipboard && (
          <Button
            onClick={() =>
              void navigator.clipboard.writeText(id).then(
                () => onCopied(true),
                () => onCopied(false),
              )
            }
          >
            Sao chép ID
          </Button>
        )}
      </div>
    </Card>
  );
}
