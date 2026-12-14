type Revision = {id: number; updatedAt: string; status: string};
type Snapshot = {serverNow:number; records:(Revision & {scheduledUploadAt:string|null; scheduleState:string|null})[]};

// Snapshots only request a canonical read. They never replace a report or queue row.
export function queueChanged(current: Revision[], incoming: Revision[]) {
  const byId = new Map(current.map(row => [row.id,row]));
  return current.length !== incoming.length || incoming.some(row => {
    const old = byId.get(row.id);
    return !old || row.updatedAt > old.updatedAt ||
      (row.updatedAt === old.updatedAt && row.status !== old.status);
  });
}

export function queueDelay(snapshot?: Snapshot) {
  if (!snapshot) return 15000;
  return snapshot.records.reduce((delay,r) => {
    if (r.status === "uploading" || (r.status === "scheduled" && r.scheduleState === "creating"))
      return 5000;
    if (r.status === "scheduled" && r.scheduledUploadAt &&
        Date.parse(r.scheduledUploadAt) - snapshot.serverNow <= 120000)
      return Math.min(delay,10000);
    if (["uploaded","upload_failed"].includes(r.status) &&
        snapshot.serverNow - Date.parse(r.updatedAt) < 300000) return Math.min(delay,15000);
    return delay;
  },60000);
}

export function dueText(trigger: string, serverNow?: number) {
  if (serverNow == null) return "";
  const elapsed = serverNow - Date.parse(trigger);
  if (!Number.isFinite(elapsed) || elapsed < 0) return "";
  return elapsed < 120000 ? "到期，等待分钟轮询" :
    `已逾期 ${Math.floor(elapsed/60000)} 分钟，仍未见派发，请核对轮询记录`;
}

export function noticeStatus(at: string|null, error: string|null) {
  if (error?.includes("主聊天")) return "历史渠道记录，旁聊状态未知";
  if (at && error) return "回写冲突 · " + error;
  return at ? "已回写成功" : error ? "失败 · " + error : "暂无回写";
}

// The display clock may advance between reads, but never drives a dispatch.
export function snapshotTime(serverNow: number | undefined, received: number, now: number) {
  if (serverNow == null || !received || now-received > 90000) return undefined;
  return serverNow + Math.max(0,now-received);
}

type NoticeRecord = {
  status: string;
  successWechatNotifiedAt: string|null; successWechatNotifyError: string|null;
  sideChatNotifiedAt: string|null; sideChatNotifyError: string|null;
  wechatNotifiedAt: string|null; wechatNotifyError: string|null;
  failureSideChatNotifiedAt: string|null; failureSideChatNotifyError: string|null;
};
export function noticeCounts(records: NoticeRecord[], side: boolean) {
  const counts = {sent:0,failed:0,unknown:0};
  for (const r of records) {
    const ok = r.status === "uploaded";
    if (!ok && r.status !== "upload_failed") continue;
    const at = side ? (ok ? r.sideChatNotifiedAt : r.failureSideChatNotifiedAt)
      : (ok ? r.successWechatNotifiedAt : r.wechatNotifiedAt);
    const error = side ? (ok ? r.sideChatNotifyError : r.failureSideChatNotifyError)
      : (ok ? r.successWechatNotifyError : r.wechatNotifyError);
    if (error?.includes("主聊天") || (!!at === !!error)) counts.unknown++;
    else if (at) counts.sent++;
    else counts.failed++;
  }
  return counts;
}
