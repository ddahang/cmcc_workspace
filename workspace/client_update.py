"""Download, verify and apply Windows client updates without touching user data."""
from __future__ import annotations

import ctypes
from ctypes import wintypes
import hashlib
import logging
import os
from pathlib import Path
import shutil
import subprocess
from urllib.request import Request, urlopen

MAX_DOWNLOAD_BYTES = 512 * 1024 * 1024
USER_AGENT = 'LingxiWorkspace-Updater'


class UpdateError(RuntimeError):
    pass


def parse_checksums(content: str) -> dict[str, str]:
    result = {}
    for line in content.splitlines():
        line = line.strip()
        if not line or line.startswith('#'):
            continue
        parts = line.split(None, 1)
        if len(parts) != 2:
            continue
        digest, name = parts
        name = name.strip().lstrip('*')
        if len(digest) == 64 and all(char in '0123456789abcdefABCDEF' for char in digest):
            result[Path(name).name] = digest.lower()
    return result


def _download(url: str, destination: Path, *, timeout: int = 30) -> None:
    request = Request(url, headers={'User-Agent': USER_AGENT})
    temporary = destination.with_name(destination.name + '.part')
    try:
        with urlopen(request, timeout=timeout) as response, temporary.open('wb') as output:
            total = 0
            while chunk := response.read(1024 * 1024):
                total += len(chunk)
                if total > MAX_DOWNLOAD_BYTES:
                    raise UpdateError('更新包超过允许的最大大小。')
                output.write(chunk)
        os.replace(temporary, destination)
    except UpdateError:
        temporary.unlink(missing_ok=True)
        raise
    except OSError as error:
        temporary.unlink(missing_ok=True)
        raise UpdateError('更新包下载失败，请检查网络后重试。') from error


def _fetch_checksums(url: str) -> dict[str, str]:
    if not url:
        raise UpdateError('发布缺少 SHA256SUMS.txt，无法校验更新包。')
    request = Request(url, headers={'User-Agent': USER_AGENT})
    try:
        with urlopen(request, timeout=30) as response:
            content = response.read(1024 * 1024).decode('utf-8-sig')
    except OSError as error:
        raise UpdateError('无法下载更新校验文件。') from error
    checksums = parse_checksums(content)
    if not checksums:
        raise UpdateError('更新校验文件格式无效。')
    return checksums


def _sha256_file(path: Path) -> str:
    digest = hashlib.sha256()
    with path.open('rb') as stream:
        while chunk := stream.read(1024 * 1024):
            digest.update(chunk)
    return digest.hexdigest()


def prepare_update(asset_url: str, checksum_url: str, asset_name: str, update_dir: Path) -> Path:
    update_dir.mkdir(parents=True, exist_ok=True)
    checksums = _fetch_checksums(checksum_url)
    expected = checksums.get(asset_name)
    if not expected:
        raise UpdateError('更新校验文件中没有对应 EXE 的 SHA256。')
    destination = update_dir / asset_name
    _download(asset_url, destination)
    digest = _sha256_file(destination)
    if digest != expected:
        destination.unlink(missing_ok=True)
        raise UpdateError('更新包 SHA256 校验失败，已拒绝安装。')
    return destination


def _wait_for_process(pid: int, timeout: float = 45.0) -> None:
    if os.name != 'nt':
        raise UpdateError('自动更新仅支持 Windows。')
    kernel32 = ctypes.WinDLL('kernel32', use_last_error=True)
    kernel32.OpenProcess.argtypes = [wintypes.DWORD, wintypes.BOOL, wintypes.DWORD]
    kernel32.OpenProcess.restype = wintypes.HANDLE
    kernel32.WaitForSingleObject.argtypes = [wintypes.HANDLE, wintypes.DWORD]
    kernel32.WaitForSingleObject.restype = wintypes.DWORD
    kernel32.CloseHandle.argtypes = [wintypes.HANDLE]
    synchronize = 0x00100000
    handle = kernel32.OpenProcess(synchronize, False, pid)
    if not handle:
        error = ctypes.get_last_error()
        if error == 87:
            return
        raise UpdateError(f'无法等待旧客户端退出（Win32 {error}）。')
    try:
        result = kernel32.WaitForSingleObject(handle, int(timeout * 1000))
        if result != 0:
            raise UpdateError('旧客户端未能在超时时间内退出，更新已取消。')
    finally:
        kernel32.CloseHandle(handle)


def launch_updater(current_exe: Path, update_file: Path, current_pid: int) -> None:
    command = [str(update_file), '--apply-update', '--current-exe', str(current_exe),
               '--current-pid', str(current_pid)]
    subprocess.Popen(command, close_fds=True)


def apply_update_and_restart(current_exe: Path, update_file: Path, current_pid: int) -> None:
    current_exe = current_exe.resolve()
    update_file = update_file.resolve()
    if current_exe == update_file or not current_exe.is_file() or not update_file.is_file():
        raise UpdateError('更新文件路径无效。')
    _wait_for_process(current_pid)
    pending = current_exe.with_name(current_exe.name + '.new')
    try:
        shutil.copy2(update_file, pending)
        os.replace(pending, current_exe)
    except OSError as error:
        pending.unlink(missing_ok=True)
        raise UpdateError('替换客户端失败，请检查目录写入权限后重试。') from error
    subprocess.Popen([str(current_exe)], close_fds=True)
    try:
        update_file.unlink(missing_ok=True)
    except OSError:
        pass
