import type { AuditEntry } from "@hv/contracts";
import { apiGet } from "../../../lib/api";
import { getTranslate } from "../../../lib/locale";
import { formatDateTime } from "../../../lib/money";
import { currentUser } from "../../../lib/session";

/** The organization's audit log: table and record as stored, for checking who changed what. */
export default async function AuditLogPage() {
  const { locale, t } = await getTranslate();
  const [entries, user] = await Promise.all([apiGet<AuditEntry[]>("/audit-log?limit=500"), currentUser()]);
  return (
    <main>
      <h1>{t("audit.title")}</h1>
      <p className="muted">{t("audit.intro")}</p>
      <table>
        <thead>
          <tr>
            <th>{t("audit.at")}</th>
            <th>{t("audit.who")}</th>
            <th>{t("audit.what")}</th>
            <th>{t("audit.record")}</th>
          </tr>
        </thead>
        <tbody>
          {entries.map((e) => (
            <tr key={e.id}>
              <td>{formatDateTime(e.at, locale)}</td>
              <td>{e.userId === null ? t("audit.system") : e.userId === user?.userId ? user.email : e.userId}</td>
              <td className="mono">
                {e.operation} {e.tableName}
              </td>
              <td className="mono">{e.rowId}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </main>
  );
}
