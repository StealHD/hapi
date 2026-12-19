"""Package only public test runtime files. The installed Codex binary stays on the user's PC."""
from pathlib import Path
from hashlib import sha256
from zipfile import ZipFile, ZIP_DEFLATED
import subprocess

base = Path(__file__).resolve().parent
root = base.parent
out = base / 'dist'
name = 'HAPI-Windows-Check-x64'
archive = out / (name + '.zip')
version = 'windows-preview-20261220.1'
commit = subprocess.check_output(['git', 'rev-parse', 'HEAD'], cwd=root, text=True).strip()

def windows_text(source):
    return b'\xef\xbb\xbf' + source.read_text(encoding='utf-8-sig').replace('\n', '\r\n').encode('utf-8')

def digest(data):
    return sha256(data).hexdigest()

files = {
    'Start.cmd': (base/'Start.cmd').read_text().replace('\n','\r\n').encode('utf-8'),
    'Start-4G.cmd': (base/'Start-4G.cmd').read_text().replace('\n','\r\n').encode('utf-8'),
    'Check-Desktop.ps1': windows_text(base/'Check-Desktop.ps1'),
    'Start.exe': (out/'Start.exe').read_bytes(),
    'Windows-Test-Engine.exe': (out/'Windows-Test-Engine.exe').read_bytes(),
    'README.md': windows_text(base/'README.md'),
    'PROMPT.txt': windows_text(base/'PROMPT.txt'),
    'VERSION': (version + ' ' + commit + '\r\n').encode('ascii'),
    'LICENSE': (root/'LICENSE').read_bytes(),
    'NOTICE.txt': (root/'cli/NOTICE').read_bytes(),
    'TUNWG-LICENSE.txt': (root/'shared/tools/tunwg/LICENSE').read_bytes(),
    'DIFFTASTIC-LICENSE.txt': (root/'cli/tools/licenses/difftastic-LICENSE').read_bytes(),
    'RIPGREP-LICENSE.txt': (root/'cli/tools/licenses/ripgrep-LICENSE').read_bytes(),
}
if digest(files['Windows-Test-Engine.exe']).encode() not in files['Start.exe']:
    raise RuntimeError('Launcher does not match the bundled engine')
if version.encode() not in files['Start.exe']:
    raise RuntimeError('Wrong launcher version')
files['SHA256SUMS'] = ''.join(digest(data)+'  '+file+'\n' for file,data in files.items()).encode()
with ZipFile(archive, 'x', compression=ZIP_DEFLATED, compresslevel=9) as z:
    for file,data in files.items():
        z.writestr(name+'/'+file, data)
with ZipFile(archive) as z:
    if z.testzip() or len(z.infolist()) != len(files) or any(z.read(name+'/'+f) != b for f,b in files.items()):
        raise RuntimeError('ZIP verification failed')
(out/'SHA256SUMS').write_text(digest(archive.read_bytes())+'  '+archive.name+'\n', encoding='ascii')
print((out/'SHA256SUMS').read_text().strip())
