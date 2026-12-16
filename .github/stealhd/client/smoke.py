"""Exercise the published archive on the OS that will actually run it."""
import hashlib
import os
import platform
import subprocess
import sys
import tempfile
import zipfile
from pathlib import Path


def main():
    folder, tag, commit = sys.argv[1:]
    system = platform.system()
    windows = system == 'Windows'
    binary = 'hapi.exe' if windows else 'hapi'
    archive = Path(folder) / {
        'Darwin': 'HAPI-Mac-Apple-Silicon.zip',
        'Linux': 'HAPI-Linux-x86_64.zip',
        'Windows': 'HAPI-Windows-x64.zip',
    }[system]
    with tempfile.TemporaryDirectory() as private:
        home = Path(private) / 'test user'
        home.mkdir()
        env = dict(os.environ, HOME=str(home), USERPROFILE=str(home), LOCALAPPDATA=str(home / 'Local'),
                   HAPI_HOME=str(home / 'not-ours'), HAPI_API_URL='https://wrong.invalid', CLI_API_TOKEN='test-only')
        with zipfile.ZipFile(archive) as package:
            expected = {binary, 'README.txt', 'PROMPT.txt', 'LICENSE', 'NOTICE.txt', 'VERSION', 'SHA256SUMS'}
            assert sorted(package.namelist()) == sorted(expected)
            assert package.read('VERSION').decode().splitlines()[:2] == [tag, commit]
            sums = {name: digest for digest, name in
                    (line.split('  ') for line in package.read('SHA256SUMS').decode().splitlines())}
            assert set(sums) == expected - {'SHA256SUMS'}
            for name, digest in sums.items():
                assert hashlib.sha256(package.read(name)).hexdigest() == digest
        # Match the updater's system extractor, including Windows' built-in bsdtar.
        exe = home / binary
        command = ([str(Path(os.environ['SYSTEMROOT']) / 'System32' / 'tar.exe'), '-xOf'] if windows
                   else ['/usr/bin/unzip', '-p'])
        with exe.open('wb') as target:
            subprocess.run([*command, archive, binary], stdout=target, check=True)
        exe.chmod(0o700)

        def run(*args):
            return subprocess.check_output(args, cwd=home, env=env, timeout=60).decode().strip()

        project = home / 'Test workspace'
        project.mkdir()
        flags = ['--workspace-root', str(project)] if system == 'Darwin' else []
        installed = run(exe, 'install', 'https://hub.invalid:3445', *flags)
        if flags:
            assert 'Workspace access verified for 1 project' in installed
        launcher = (home / 'Local/Programs/HAPI-Senmora/hapi-senmora.cmd' if windows
                    else home / '.local/bin/hapi-senmora')
        assert run(launcher, '--version') == f'hapi-senmora {tag} {commit}'
        if flags:
            assert 'Workspace access verified for 1 project' in run(launcher, 'runner', 'check-access', *flags)
            rejected = subprocess.run([launcher, 'runner', 'check-access', '--workspace-root', home / 'missing'],
                                      cwd=home, env=env, capture_output=True, timeout=60)
            assert rejected.returncode and b'Workspace access failed' in rejected.stderr
        assert 'Project sync is off' in run(launcher, 'projects', 'status')
        status = run(launcher, 'auth', 'status')
        assert 'https://hub.invalid:3445' in status and 'CLI_API_TOKEN: missing' in status
        assert not (home / 'not-ours').exists()
        assert not (home / '.hapi-senmora/settings.json').exists()
        print(f'{archive.name} verified on {system}')


if __name__ == '__main__':
    main()
