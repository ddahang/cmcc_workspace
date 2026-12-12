"""Windows desktop entry: default browser, LAN service and notification tray."""
from __future__ import annotations
import argparse
import ctypes
import hmac
import json
import logging
from logging.handlers import RotatingFileHandler
try:
    import msvcrt
except ImportError:
    msvcrt = None
import os
from pathlib import Path
import re
import secrets
import sys
import threading
from urllib.request import Request, urlopen

MAX_WINDOW_EVENTS = 8
CLIENT_ID_PATTERN = re.compile(r'[0-9a-f]{32}')


def _valid_client_id(value) -> bool:
    return isinstance(value, str) and bool(CLIENT_ID_PATTERN.fullmatch(value))


def signal_quit(quit_event: threading.Event, window) -> None:
    with window.condition:
        quit_event.set()
        window.condition.notify_all()


def register_desktop_routes(
    app,
    window,
    *,
    quit_event: threading.Event,
    token: str,
    port_getter,
    version: str,
    open_window,
    tray_visible=lambda: False,
):
    from flask import Response, jsonify, request

    active_streams = 0

    @app.get('/_desktop/window-events')
    def window_events():
        nonlocal active_streams
        client_id = request.args.get('id', '')
        if not _valid_client_id(client_id):
            return jsonify(error='窗口标识无效'), 400
        current_port = int(request.environ.get('SERVER_PORT') or port_getter())
        with window.condition:
            if active_streams >= MAX_WINDOW_EVENTS:
                return jsonify(error='桌面窗口事件连接数已达上限。', code='TOO_MANY_STREAMS'), 429
            active_streams += 1
        released = False

        def release():
            nonlocal active_streams, released
            with window.condition:
                if released:
                    return
                released = True
                active_streams -= 1
            window.detach(client_id)

        try:
            window.attach(client_id)
            with window.condition:
                initial_revision = window.focus_revision
        except Exception:
            release()
            raise

        def events():
            revision = initial_revision
            try:
                if quit_event.is_set() or current_port != port_getter():
                    return
                yield 'data: ' + json.dumps({'focus': revision}) + '\n\n'
                while not quit_event.is_set() and current_port == port_getter():
                    with window.condition:
                        window.condition.wait_for(
                            lambda: quit_event.is_set()
                            or revision != window.focus_revision
                            or current_port != port_getter(),
                            timeout=10,
                        )
                        revision = window.focus_revision
                    if quit_event.is_set() or current_port != port_getter():
                        break
                    yield 'data: ' + json.dumps({'focus': revision}) + '\n\n'
            finally:
                release()

        response = Response(events(), mimetype='text/event-stream')
        response.call_on_close(release)
        return response

    @app.post('/_desktop/window-closed')
    def window_closed():
        payload = request.get_json(silent=True)
        client_id = payload.get('id') if isinstance(payload, dict) else None
        if not _valid_client_id(client_id):
            return jsonify(error='窗口标识无效'), 400
        window.detach(client_id)
        return jsonify(ok=True)

    @app.post('/_desktop/<command>')
    def desktop_command(command):
        if not hmac.compare_digest(request.headers.get('Authorization', ''), 'Bearer ' + token):
            return jsonify(error='客户端控制凭据无效'), 403
        if command == 'quit':
            signal_quit(quit_event, window)
        elif command == 'open':
            open_window()
        else:
            return jsonify(error='未知客户端指令'), 404
        return jsonify(ok=True)

    @app.get('/_desktop/info')
    def desktop_info():
        with window.condition:
            window_clients = len(window.clients)
            opens = window.opens
        return jsonify(
            product='lingxi-workspace',
            version=version,
            tray=bool(tray_visible()),
            browser='system-default',
            window_clients=window_clients,
            opens=opens,
        )


def write_control_file(control_file: Path, payload: dict) -> None:
    from workspace.file_security import atomic_write_json
    atomic_write_json(control_file, payload, private=True)


def main():
    parser=argparse.ArgumentParser()
    parser.add_argument('--data-dir',type=Path)
    parser.add_argument('--port',type=int)
    interface=parser.add_mutually_exclusive_group()
    interface.add_argument('--headless',action='store_true',help='Run the local service without the tray (verification).')
    interface.add_argument('--open',dest='open_browser',action='store_true',help='Open the workbench in the default browser.')
    parser.add_argument('--quit',action='store_true',help='Exit this user data directory\'s running client.')
    parser.add_argument('--apply-update',action='store_true',help=argparse.SUPPRESS)
    parser.add_argument('--current-exe',type=Path,help=argparse.SUPPRESS)
    parser.add_argument('--current-pid',type=int,help=argparse.SUPPRESS)
    options=parser.parse_args()
    if options.apply_update:
        if not options.current_exe or not options.current_pid:
            raise SystemExit('更新参数不完整。')
        from workspace.client_update import apply_update_and_restart
        apply_update_and_restart(options.current_exe,Path(sys.executable),options.current_pid)
        return
    if options.data_dir:os.environ['LINGXI_DATA_DIR']=str(options.data_dir.resolve())
    from runtime_paths import ROOT,DATA_DIR,VERSION,prepare_runtime_data
    from workspace.file_security import tighten_private_path
    if not options.quit:prepare_runtime_data()
    DATA_DIR.mkdir(mode=0o700,parents=True,exist_ok=True)
    tighten_private_path(DATA_DIR,is_dir=True,ignore_missing=False)
    control_file=DATA_DIR/'desktop-instance.json'

    def write_control(payload):
        write_control_file(control_file,payload)

    def running_command(command):
        info=json.loads(control_file.read_text('utf-8'))
        request=Request(f'http://127.0.0.1:{int(info["port"])}/_desktop/{command}',data=b'{}',
            headers={'Content-Type':'application/json','Authorization':'Bearer '+info['token']})
        with urlopen(request,timeout=10) as response:return json.load(response)

    if options.quit:
        running_command('quit');return
    lock_file=DATA_DIR/'desktop.lock'
    lock=lock_file.open('a+b')
    tighten_private_path(lock_file,is_dir=False,ignore_missing=True)
    lock.seek(0);lock.write(b'1');lock.flush();lock.seek(0)
    try:msvcrt.locking(lock.fileno(),msvcrt.LK_NBLCK,1)
    except OSError:
        lock.close()
        try:
            info=json.loads(control_file.read_text('utf-8'))
            if not isinstance(info,dict) or info.get('version')!=VERSION:
                if isinstance(info,dict) and info.get('version'):
                    ctypes.windll.user32.MessageBoxW(None,'请先从托盘退出旧版本客户端，再运行新版本。账号和任务会保留。','本地工具台',0x40)
                return
            if options.open_browser:running_command('open')
        except (OSError,ValueError):
            pass
        return
    log_file=DATA_DIR/'desktop.log'
    handler=RotatingFileHandler(log_file,maxBytes=2*1024*1024,backupCount=2,encoding='utf-8')
    tighten_private_path(log_file,is_dir=False,ignore_missing=True)
    logging.basicConfig(handlers=[handler],level=logging.WARNING)
    from app import app
    app.config['SESSION_COOKIE_NAME']='lingxi_desktop_session'
    app.extensions['recharge_app'].config['SESSION_COOKIE_NAME']='lingxi_desktop_recharge_session'
    from workspace.lifecycle import start_runtime_services, stop_runtime_services
    from workspace.network_access import create_http_server
    from workspace.clients.desktop_browser import DefaultBrowserWindow,wait_for_page
    quit_event=threading.Event();token=secrets.token_urlsafe(32);icon=None
    def update_port(port):
        updated={**instance,'port':port}
        write_control(updated)
        with window.condition:
            window.url=f'http://127.0.0.1:{port}/?desktop=1'
            window.pending_until=0
            window.condition.notify_all()

    server=create_http_server(app,options.port,fallback_if_occupied=True,on_port_changed=update_port)
    port=server.effective_port;url=f'http://127.0.0.1:{port}/?desktop=1'
    window=DefaultBrowserWindow(url)

    def open_window(*_):
        if options.headless:return
        window.open()

    register_desktop_routes(
        app,
        window,
        quit_event=quit_event,
        token=token,
        port_getter=lambda:server.effective_port,
        version=VERSION,
        open_window=open_window,
        tray_visible=lambda:bool(icon and icon.visible),
    )
    app.extensions['desktop_shutdown']=lambda:signal_quit(quit_event,window)

    instance={'pid':os.getpid(),'port':port,'token':token,'version':VERSION}
    write_control(instance)
    threading.Thread(target=server.run,daemon=True,name='desktop-http').start()
    wait_for_page(url)
    start_runtime_services(app)
    try:
        if options.headless:quit_event.wait()
        else:
            if options.open_browser:open_window()
            import pystray
            from PIL import Image
            icon=pystray.Icon('LingxiWorkspace',Image.open(ROOT/'static/app.ico'),
                f'本地工具台 v{VERSION}（关闭窗口后任务仍在运行）',pystray.Menu(
                    pystray.MenuItem('打开工具台',open_window,default=True),
                    pystray.MenuItem('打开数据目录',lambda *_:os.startfile(DATA_DIR)),
                    pystray.MenuItem('退出客户端',lambda *_:signal_quit(quit_event,window))))
            def watch_exit():
                quit_event.wait();icon.stop()
            threading.Thread(target=watch_exit,daemon=True).start()
            icon.run()
    finally:
        signal_quit(quit_event,window)
        stop_runtime_services(
            app,
            server=server,
            extra_steps=(
                ('control_file', lambda: control_file.unlink(missing_ok=True)),
                ('lock', lock.close),
            ),
            label='桌面',
            logger=logging.getLogger(__name__),
        )


if __name__=='__main__':
    try:main()
    except Exception:
        logging.exception('Desktop startup or shutdown failed')
        import ctypes
        ctypes.windll.user32.MessageBoxW(None,'客户端启动失败。请完整解压发布包，并查看数据目录中的 desktop.log。',
            '本地工具台',0x10)
