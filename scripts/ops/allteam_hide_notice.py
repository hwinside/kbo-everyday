"""Read-only allteam cron moderation notices. Unscheduled until delivery policy and deployment are confirmed."""
import hmac, json, re, subprocess, sys, os, fcntl
from pathlib import Path
TARGET = re.compile(r'slack:C0CRZ6NNS1K:[0-9]+\.[0-9]{6}')
SQL="""select l.id as event,l.target_id as post,to_char(l.created_at at time zone 'Asia/Seoul','YYYY-MM-DD HH24:MI') kst,
  to_char(p.created_at at time zone 'Asia/Seoul','YYYY-MM-DD HH24:MI') written,p.board_type board,
  jsonb_array_length(p.team_tags) tags,
  left(case when nullif(a.nickname,'') is null then p.content else replace(p.content,a.nickname,'[가림]') end,400) as summary,substr(l.reason,length('[allteam-cron:v1] ')+1) as reason
 from public.content_moderation_log l join public.posts p on p.id=l.target_id
 left join public.profiles a on a.id=p.author_id
 join public.content_moderation_state s on s.target_type='post' and s.target_id=p.id and s.hidden and s.updated_at=l.created_at and s.reason=l.reason
 where l.target_type='post' and l.hidden and l.reason like '[allteam-cron:v1] 크론 자동 판정: %' and p.is_hidden and p.board_type in ('free','team','player','poll')
 order by l.id desc limit 1000"""
def clean(value):
    s=re.sub(r'https?://\S+|\S+@\S+|(?:\d[\s.-]*){7,}|<[^>]*>|@\S+|\S{2,}님\b', '[가림]', str(value),flags=re.I)
    return re.sub(r'[<>@&`*_~|]',' ', ' '.join(s.split()))[:100]
def select_batch(rows,seen):
    return [row for row in reversed(rows) if row['event'] not in seen][:1]

def notice(r):
    e=int(r['event']);p=int(r['post'])
    if min(e,p)<1: raise ValueError('id')
    key=os.environ['ALLTEAM_RESTORE_SIGNING_KEY']
    if len(key)<32: raise ValueError('missing signing configuration')
    sig=hmac.digest(key.encode(),f'allteam:v1:{e}'.encode(),'sha256').hex()
    board={'team':'팀','player':'선수','poll':'투표','free':'일반'}[r['board']]
    return (f"[삼순이] 자동 숨김 검토 · 게시글 #{p} · 숨김 {r['kst']} KST\n작성 {r['written']} KST · 야구 게시판({board}) · 팀 태그 {int(r['tags'])}개\n내용 발췌: {clean(r['summary'] or '') or '텍스트 없음'}\n사유: {clean(r['reason'])}\n"
            f"<https://keubo.fan/admin/reports|관리자 화면> · <https://keubo.fan/admin/allteam-restore?event={e}#{sig}|원복 검토 · 7일 이내>")
def main():
    home = os.environ.get('HERMES_HOME')
    if not home or not Path(home).is_absolute():
        raise ValueError('absolute HERMES_HOME required')
    ROOT = Path(home)
    os.umask(0o077)
    path=ROOT/'cron'/'allteam-hide-notice.json'
    with path.with_suffix('.lock').open('a') as lock:
        fcntl.flock(lock,fcntl.LOCK_EX)
        raw=subprocess.run(['/opt/homebrew/bin/supabase','db','query','--remote=lbmbdjgsnenqjwjotoei','--read-only','-o','json',SQL],check=True,text=True,capture_output=True,timeout=40,cwd=ROOT).stdout
        rows=json.JSONDecoder().raw_decode(raw[raw.index('{'):])[0]['rows']
        if len(rows)>=1000: raise RuntimeError('notice window full; reconcile before continuing')
        if '--preview' in sys.argv:
            print('eligible:',len(rows));return
        jobs=json.loads((ROOT/'cron/jobs.json').read_text())
        job,=[j for j in jobs['jobs'] if j.get('script')==Path(__file__).name]
        target = job.get('deliver')
        if not isinstance(target, str) or not TARGET.fullmatch(target):
            raise ValueError('invalid allteam notice destination')
        prior=json.loads(path.read_text()) if path.exists() else {}
        seen=set(prior.get('seen',[]))
        if job.get('last_run_at')!=prior.get('prior') and job.get('last_status')=='ok' and not job.get('last_delivery_error') and not job.get('last_delivery_unverified'):
            seen.update(prior.get('pending',[]))
        batch=select_batch(rows,seen)
        text='\n\n'.join(map(notice,batch))
        tmp=path.with_suffix('.tmp');tmp.write_text(json.dumps(dict(seen=sorted(seen),pending=[r['event'] for r in batch],prior=job.get('last_run_at'))));tmp.replace(path)
        if text:print(text)
if __name__=='__main__':main()