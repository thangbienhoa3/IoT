import { useState, type ReactNode } from "react";
import { sampleTime } from "./api.js";
import {
  commandLabels,
  errorLabels,
  eventLabels,
  poseLabels,
  shortId,
  statusLabels,
  statusTones,
  type FaceCommand,
  type FaceEvent,
  type KitUser,
} from "./face-labels.js";
import type { FaceTemplate } from "./face-templates.js";
import { Badge, Card, CardHead, Cell, Pager, Row, Sub, Table } from "./ui.js";

function LogTable({
  title,
  cols,
  empty,
  rows,
}: {
  title: string;
  cols: readonly (readonly [string, string])[];
  empty: string;
  rows: ReactNode[];
}) {
  const [pageSize, setPageSize] = useState(5);
  const [page, setPage] = useState(0);
  const current = Math.min(page, Math.max(0, Math.ceil(rows.length / pageSize) - 1));
  const start = current * pageSize;
  return (
    <Card>
      <CardHead title={title} sub={rows.length ? `${rows.length} gần nhất` : undefined} />
      {rows.length ? (
        <>
          <Table label={title} cols={cols}>{rows.slice(start, start + pageSize)}</Table>
          {rows.length > 5 && (
            <Pager
              page={current}
              pageSize={pageSize}
              hasMore={start + pageSize < rows.length}
              setPage={setPage}
              setPageSize={setPageSize}
            />
          )}
        </>
      ) : (
        <p className="text-muted">{empty}</p>
      )}
    </Card>
  );
}

const seconds = (from: string, to: string) => (Date.parse(to) - Date.parse(from)) / 1000;

export function FaceLog({
  events,
  commands,
  users,
  templates,
}: {
  events: FaceEvent[];
  commands: FaceCommand[];
  users: KitUser[];
  templates: FaceTemplate[];
}) {
  return (
    <>
      <LogTable
        title="Lịch sử nhận diện"
        empty="Chưa có sự kiện nhận diện."
        cols={[["Sự kiện", "w-[24%]"], ["Kết quả", "w-[46%]"], ["Thời điểm", "w-[30%]"]]}
        rows={events.map((event) => {
          const pose = templates.find(
            (t) =>
              t.template_id === event.template_id &&
              t.store_epoch === event.store_epoch &&
              t.user_id === event.user_id,
          )?.pose_tag;
          const details = [
            pose && `Góc ${poseLabels[pose].toLowerCase()}`,
            event.template_id !== null && `mẫu #${event.template_id}`,
            event.score !== null && `điểm ${event.score.toFixed(3)}`,
            event.margin !== null && `chênh lệch ${event.margin.toFixed(3)}`,
          ]
            .filter(Boolean)
            .join(", ");
          const delay = event.occurred_at
            ? Math.abs(seconds(event.occurred_at, event.received_at))
            : null;
          const { label, tone } = eventLabels[event.event_type];
          return (
            <Row key={event.event_id}>
              <Cell at="end"><Badge tone={tone}>{label}</Badge></Cell>
              <Cell at="main">
                {event.user_id ? (
                  <strong className="font-semibold" title={event.user_id}>
                    {event.display_name ?? shortId(event.user_id)}
                  </strong>
                ) : (
                  <span className="text-muted">Không khớp người nào</span>
                )}
                {details && <Sub className="first-letter:uppercase">{details}</Sub>}
              </Cell>
              <Cell at="sub" className="text-muted">
                {sampleTime(event.occurred_at ?? event.received_at, true)}
                {delay === null ? (
                  <Sub>Kit chưa đồng bộ giờ</Sub>
                ) : (
                  delay > 5 && <Sub>Máy chủ nhận trễ {Math.round(delay)} giây</Sub>
                )}
              </Cell>
            </Row>
          );
        })}
      />
      <LogTable
        title="Lịch sử thao tác"
        empty="Chưa có thao tác nào được ghi nhận."
        cols={[["Lệnh", "w-[26%]"], ["Trạng thái", "w-[18%]"], ["Kết quả", "w-[34%]"], ["Thời điểm", "w-[22%]"]]}
        rows={commands.map((command) => {
          const user = users.find((u) => u.user_id === command.user_id);
          const count = command.result_template_count ?? 0;
          const result =
            command.command_type === "face.enroll" && count > 1
              ? `Đã lưu ${count} mẫu`
              : command.result_template_id !== null
                ? `Mẫu #${command.result_template_id}`
                : null;
          return (
            <Row key={command.id}>
              <Cell at="main" className="font-semibold">{commandLabels[command.command_type]}</Cell>
              <Cell at="end">
                <Badge tone={statusTones[command.status]}>{statusLabels[command.status]}</Badge>
              </Cell>
              <Cell at="sub">
                {user && <span title={user.user_id}>{user.display_name}</span>}
                {result && <Sub>{result}</Sub>}
                {command.result_removed !== null && <Sub>Đã xóa {command.result_removed} mẫu</Sub>}
                {command.error_code && (
                  <Sub>
                    {errorLabels.get(command.error_code) ?? "Kit trả về lỗi."}{" "}
                    <code className="font-mono">{command.error_code}</code>
                  </Sub>
                )}
              </Cell>
              <Cell at="sub" className="text-muted">
                {sampleTime(command.issued_at, true)}
                {command.finished_at && (
                  <Sub>mất {Math.round(seconds(command.issued_at, command.finished_at))} giây</Sub>
                )}
              </Cell>
            </Row>
          );
        })}
      />
    </>
  );
}
