import {timingSafeEqual} from "node:crypto";
export const driveCronPath="/api/internal/drive-backup";
export function driveAuthorized(req: Request){
    const secret=process.env.DRIVE_BACKUP_CRON_TOKEN;
    if(req.method!=="POST"||!secret||secret.length<32)return false;
    const expected=Buffer.from("Bearer "+secret);
    const actual=Buffer.from(req.headers.get("authorization")??"");
    return actual.length===expected.length&&timingSafeEqual(actual,expected);
}
