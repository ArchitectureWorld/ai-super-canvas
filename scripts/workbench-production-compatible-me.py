"""Owned loopback manual demo: actual ME HTTP and trusted bounded code binding."""
import json, os, re, signal, stat
from pathlib import Path
from threading import Thread
from sqlalchemy import create_engine
from me_system.persistence.migrations import upgrade_database
from me_system.federation.server import create_application, create_http_server
from me_system.ingestion.codebase_collector import CodeRepositoryBinding

if os.environ.get('PROVENANCE_FIXTURE_MODE') != 'three-service-http':
    raise RuntimeError('Fixture guard failed')
if Path(__import__('me_system').__file__).resolve().parents[1] != (Path.cwd()/'worktrees/me-system/src').resolve():
    raise RuntimeError('Current ME worktree required')
url = os.environ['PROVENANCE_ME_URL']
if not re.search(r'/me_scope_three_http_[a-f0-9]{32}$', url):
    raise RuntimeError('Fixture database required')
config_file = Path(os.environ['MANUAL_DEMO_CODE_CONFIG'])
info = config_file.lstat()
if config_file.is_symlink() or info.st_uid != os.getuid() or stat.S_IMODE(info.st_mode) != 0o600:
    raise RuntimeError('Private configuration required')
config = json.loads(config_file.read_text())
repository = Path(config['root'])
if not re.fullmatch(r'/dev/shm/canvas-manual-[A-Za-z0-9]+/repository', str(repository)) or repository.is_symlink():
    raise RuntimeError('Owned repository required')
binding = CodeRepositoryBinding(config['sourceId'], config['repositoryIdentity'], config['familyRef'], config['personRef'], config['workflowId'], repository, project_paths=tuple(config['projectPaths']))
upgrade_database(url)
engine = create_engine(url)
application = create_application(engine, canvas_origin=os.environ['PROVENANCE_CANVAS_ORIGIN'], canvas_credential=lambda: 'fixture-only-me-to-canvas-token', inbound_credential=lambda: 'fixture-only-canvas-to-me-token', code_repositories={binding.source_id: binding})
server = create_http_server(('127.0.0.1', int(os.environ['PROVENANCE_ME_PORT'])), application)
signal.signal(signal.SIGTERM, lambda *_: Thread(target=server.shutdown, daemon=True).start())
print(json.dumps({'origin': f'http://127.0.0.1:{server.server_address[1]}', 'nativeCollector': True}), flush=True)
try:
    server.serve_forever()
finally:
    server.server_close()
    engine.dispose()
