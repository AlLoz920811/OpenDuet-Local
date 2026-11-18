"""Launch Bash with kernel-enforced write access only to reviewed workspace trees."""

import ctypes
import json
import os
import platform
import stat
import sys


class Ruleset(ctypes.Structure):
    _fields_ = [("handled_access_fs", ctypes.c_uint64)]


class PathRule(ctypes.Structure):
    _pack_ = 1
    _fields_ = [("allowed_access", ctypes.c_uint64), ("parent_fd", ctypes.c_int)]


WRITE_FILE = (1 << 1) | (1 << 14)  # write and truncate
WRITE_TREE = WRITE_FILE | sum(1 << bit for bit in range(4, 14))
SYSTEM_PROTECTED = {"/app", "/shared", "/proc", "/sys"}


def main():
    workspace = os.path.realpath(sys.argv[1], strict=True)
    destinations = json.loads(sys.argv[2])
    if workspace == "/" or platform.machine() not in {"x86_64", "aarch64"}:
        raise RuntimeError("unsupported workspace or architecture")
    libc = ctypes.CDLL(None, use_errno=True)

    def checked(result):
        if result < 0:
            raise OSError(ctypes.get_errno(), "Landlock rejected the operation")
        return result

    abi = libc.syscall(444, None, 0, 1)
    if abi < 3:
        raise RuntimeError("Landlock ABI 3 or later is required")
    attrs = Ruleset(WRITE_TREE)
    ruleset = checked(libc.syscall(444, ctypes.byref(attrs), ctypes.sizeof(attrs), 0))
    pinned = []

    def allow(path, pin=False):
        mode = os.lstat(path).st_mode
        if stat.S_ISLNK(mode):
            return
        rights = WRITE_TREE if stat.S_ISDIR(mode) else WRITE_FILE
        fd = os.open(path, os.O_PATH | os.O_CLOEXEC | os.O_NOFOLLOW)
        try:
            rule = PathRule(rights, fd)
            checked(libc.syscall(445, ruleset, 1, ctypes.byref(rule), 0))
        except OSError:
            os.close(fd)
            raise
        if pin:
            pinned.append(fd)
        else:
            os.close(fd)

    try:
        # Grant the usual scratch and system paths without granting any workspace ancestor.
        branch = workspace
        while branch != "/":
            parent = os.path.dirname(branch)
            with os.scandir(parent) as siblings:
                for entry in siblings:
                    if entry.path == branch or entry.path in SYSTEM_PROTECTED:
                        continue
                    if entry.path == "/dev":
                        allow("/dev/null")
                        allow("/dev/shm")
                        continue
                    try:
                        allow(entry.path)
                    except FileNotFoundError:
                        pass  # A concurrent process removed a scratch entry.
            branch = parent
        for destination in destinations:
            folder = os.path.join(workspace, destination)
            if (folder == workspace or os.path.commonpath([workspace, folder]) != workspace
                    or os.path.realpath(folder, strict=True) != folder):
                raise RuntimeError("write scope leaves the workspace")
            if not os.path.isdir(folder):
                raise RuntimeError("write scope is no longer a directory")
            allow(folder, pin=True)
        checked(libc.prctl(38, 1, 0, 0, 0))  # PR_SET_NO_NEW_PRIVS
        checked(libc.syscall(446, ruleset, 0))
    finally:
        os.close(ruleset)
    # Some Windows bind mounts (9p) can replace an idle dentry with a different inode. Keep the
    # reviewed directories pinned while Bash runs, without handing Bash their descriptors.
    if pinned and os.fork() != 0:
        _, status = os.wait()
        code = os.waitstatus_to_exitcode(status)
        sys.exit(code if code >= 0 else 128 - code)
    os.closerange(3, 1024)  # The command must not inherit the tracer's output descriptor.
    os.execv("/bin/bash", ["/bin/bash", "-c", sys.argv[3]])


if __name__ == "__main__":
    try:
        main()
    except (OSError, RuntimeError, ValueError) as error:
        print(f"OpenDuet could not protect workspace writes: {error}", file=sys.stderr)
        sys.exit(125)
