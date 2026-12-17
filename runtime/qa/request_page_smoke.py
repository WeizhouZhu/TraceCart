"""Real installed Chromium check of both capture transports; no package downloads."""
import json
import os
from pathlib import Path
import subprocess
import tempfile
import time
from playwright.sync_api import sync_playwright

ROOT = Path(__file__).resolve().parents[2]
OUTPUT = ROOT / 'tmp/request-page-smoke'


def run():
    OUTPUT.mkdir(parents=True, exist_ok=True)
    node = os.environ.get('NODE_BINARY', 'node')
    subprocess.run([node, '--input-type=module', '-e',
                    "import {build} from 'vite'; await build({configFile:false,build:{ssr:'runtime/qa/request-page-fixture.ts',outDir:'tmp/request-page-smoke',emptyOutDir:false,rolldownOptions:{output:{entryFileNames:'fixture.mjs'}}}})"],
                   cwd=ROOT, check=True)
    log = (OUTPUT / 'server.log').open('w', encoding='utf-8')
    server_info = OUTPUT / 'server.json'
    server_info.unlink(missing_ok=True)
    server = subprocess.Popen([node, 'tmp/request-page-smoke/fixture.mjs'],
                              cwd=ROOT, stdout=log, stderr=subprocess.STDOUT,
                              creationflags=getattr(subprocess, 'CREATE_NO_WINDOW', 0))
    try:
        deadline = time.monotonic() + 20
        while not server_info.exists():
            if server.poll() is not None or time.monotonic() > deadline:
                raise RuntimeError('Fixture failed; inspect tmp/request-page-smoke/server.log')
            time.sleep(.1)
        origin = json.loads(server_info.read_text(encoding='utf-8'))['origin']
        extension = OUTPUT / 'extension'
        env = dict(os.environ, TRACECART_EXTENSION_DIST=str(extension))
        subprocess.run([node, 'data-platform/extension/build.mjs', '--origin', origin], cwd=ROOT, env=env, check=True)
        results = []
        with sync_playwright() as pw:
            for mode in ['human', 'extension']:
                with tempfile.TemporaryDirectory(prefix='tracecart-page-browser-') as profile:
                    args = [] if mode == 'human' else [f'--disable-extensions-except={extension}', f'--load-extension={extension}']
                    browser = pw.chromium.launch_persistent_context(profile, channel='chromium', headless=True, args=args)
                    try:
                        page = browser.new_page()
                        page_errors = []
                        page.on('pageerror', lambda error: page_errors.append(str(error)))
                        if mode == 'human':
                            page.request.post(origin + '/qa/reset')
                            page.goto(origin + '/?race=1')
                            page.wait_for_timeout(350)
                            page.evaluate("navigator.sendBeacon=()=>false")
                            page.close()
                            page = browser.new_page()
                            page.wait_for_timeout(700)
                            closed = page.request.get(origin + '/qa/records').json()['events']
                            phases = sorted(e['payload']['phase'] for e in closed if e['eventType']=='network_request')
                            print('cold start and close', phases, len(closed))
                            end = next(e for e in closed if e['eventType']=='document_end')
                            assert sorted(e['sequence'] for e in closed)==list(range(1,end['sequence']+1))
                            assert phases == ['response','start']
                        page.request.post(origin + '/qa/reset')
                        page.goto(origin + ('/?human=1' if mode == 'human' else '/'))
                        page.wait_for_function('typeof qaApi !== "undefined"')
                        deadline = time.monotonic() + 10
                        while True:
                            records = page.request.get(origin + '/qa/records').json()
                            if any(e['eventType'] == 'page_view' for e in records['events']):
                                break
                            if time.monotonic() > deadline:
                                raise AssertionError(f'{mode}: capture did not start')
                            page.wait_for_timeout(100)
                        page.route('**/api/store/products/error', lambda route: route.abort('failed'))
                        page.evaluate('''async () => {
                          const slow = qaApi.product('slow');
                          history.pushState({}, '', '/cart');
                          await Promise.all([qaApi.cart(), qaApi.cart()]);
                          history.pushState({}, '', '/checkout');
                          await qaApi.product('error').catch(() => {});
                          await slow;
                        }''')
                        deadline = time.monotonic() + 10
                        while True:
                            records = page.request.get(origin + '/qa/records').json()
                            network = [e for e in records['events'] if e['eventType'] == 'network_request']
                            if sum(e['payload'].get('phase') == 'response' for e in network) >= 3 and any(e['payload'].get('phase') == 'error' for e in network):
                                break
                            if time.monotonic() > deadline:
                                raise AssertionError(f'{mode}: incomplete lifecycle capture')
                            page.wait_for_timeout(100)
                        requests = [r['data'] for r in records['requests'] if r['kind'] == 'request']
                        (OUTPUT / f'{mode}-records.json').write_text(json.dumps(records, indent=2), encoding='utf-8')
                        nav = next(r for r in requests if r['path'] == '/')
                        slow = next(r for r in requests if r['path'].endswith('/slow'))
                        carts = [r for r in requests if r['path'].endswith('/cart')]
                        assert slow['pageViewId'] == nav['pageViewId']
                        assert slow['documentId'] == nav['documentId']
                        assert slow['documentRequestId'] == nav['requestId']
                        assert slow['linkageEvidence'] == 'client_headers'
                        assert len(carts) == 2 and carts[0]['pageViewId'] == carts[1]['pageViewId'] != slow['pageViewId']
                        assert carts[1]['previousClientRequestId'] == carts[0]['clientRequestId']
                        assert carts[0]['previousPageViewId'] == slow['pageViewId']
                        completion = next(e for e in network if e['payload'].get('phase') == 'response' and e['payload']['clientRequestId'] == slow['clientRequestId'])
                        assert completion['pageViewId'] == slow['pageViewId']
                        assert any(e['payload'].get('phase') == 'error' for e in network)
                        assert not any(r['path'].endswith('/error') for r in requests)
                        assert not page_errors, page_errors
                        results.append({'transport': mode, 'status': 'passed', 'server_requests': len(requests),
                                        'network_lifecycle_events': len(network), 'origin_page_frozen': True,
                                        'navigation_seed_joined': True, 'same_page_order_joined': True,
                                        'failed_request_client_only': True})
                    finally:
                        browser.close()
        report = {'scope': 'isolated loopback fixture, installed Chromium, no production DB', 'results': results}
        (OUTPUT / 'result.json').write_text(json.dumps(report, ensure_ascii=False, indent=2) + '\n', encoding='utf-8')
        print(json.dumps(report, ensure_ascii=False))
    finally:
        server.terminate()
        try:
            server.wait(timeout=5)
        except subprocess.TimeoutExpired:
            server.kill()
            server.wait(timeout=5)
        log.close()


if __name__ == '__main__':
    run()
