"""Exercise the workflow's missing-source branch without installing packages."""
import os
import subprocess
import tempfile
import textwrap
from pathlib import Path

workflow = Path(__file__).resolve().parents[1] / '.github/workflows/transcode-videos.yml'
step = textwrap.dedent(workflow.read_text().split('      - name: Ensure ffmpeg', 1)[1].split('run: |\n', 1)[1].split('      - name:', 1)[0])
with tempfile.TemporaryDirectory() as tmp:
    setup = '''
set -eu
ffmpeg() { test -f "$RUNNER_TEMP/installed"; }
ffprobe() { test -f "$RUNNER_TEMP/installed"; }
sudo() {
  [[ $1 == apt-get && $3 == Dir::Etc::sourcelist=* && $5 == Dir::Etc::sourceparts=- ]]
  source_file=${3#*=}
  grep -Fqx 'URIs: https://archive.ubuntu.com/ubuntu' "$source_file"
  grep -Fqx 'Suites: resolute resolute-updates' "$source_file"
  grep -Fqx 'Signed-By: /usr/share/keyrings/ubuntu-archive-keyring.gpg' "$source_file"
  case " $* " in *' update ') touch "$RUNNER_TEMP/updated";; *' install -y ffmpeg ') test -f "$RUNNER_TEMP/updated" && touch "$RUNNER_TEMP/installed";; *) return 1;; esac
}
'''
    os_release = Path(tmp) / 'os-release'
    os_release.write_text('ID=ubuntu\nVERSION_CODENAME=resolute\n')
    script = step.replace('/etc/apt/sources.list.d/ubuntu.sources', tmp + '/missing').replace('/etc/os-release', str(os_release))
    subprocess.run(['bash', '-c', setup + script], env={**os.environ, 'RUNNER_TEMP': tmp}, check=True)
    assert (Path(tmp) / 'installed').exists()
