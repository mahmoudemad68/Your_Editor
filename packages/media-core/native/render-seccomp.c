/* Issue #50: narrows the syscall profile of the render executor process tree.
 *
 * The image ENTRYPOINT. It stacks one filter on top of the container runtime's
 * profile (never instead of it) and then execs the executor. Filters are
 * inherited across fork/exec and cannot be removed, so Node, the render child,
 * Chromium, the Remotion compositor and FFmpeg all run under it.
 *
 * It refuses to run unless the runtime already set no-new-privileges and a
 * seccomp filter. Otherwise this filter would hide a missing runtime control
 * from assertRenderIsolation().
 *
 * --check succeeds only when every syscall below is denied in the caller's own
 * profile. Its arguments are invalid, so an unfiltered call has no effect.
 */
#define _GNU_SOURCE
#include <errno.h>
#include <linux/audit.h>
#include <linux/filter.h>
#include <linux/seccomp.h>
#include <stddef.h>
#include <stdio.h>
#include <string.h>
#include <sys/prctl.h>
#include <sys/ptrace.h>
#include <sys/syscall.h>
#include <unistd.h>

#if !defined(__x86_64__)
#error The render executor image is linux/amd64 only
#endif
#define X32_SYSCALL_BIT 0x40000000

#define LOAD(field) BPF_STMT(BPF_LD | BPF_W | BPF_ABS, offsetof(struct seccomp_data, field))
#define RETURN(action) BPF_STMT(BPF_RET | BPF_K, action)
#define DENIED RETURN(SECCOMP_RET_ERRNO | EPERM)
#define DENY(nr) BPF_JUMP(BPF_JMP | BPF_JEQ | BPF_K, nr, 0, 1), DENIED

static int fail(const char *reason) {
  fprintf(stderr, "Render seccomp profile unavailable: %s.\n", reason);
  return 125;
}

static int install(void) {
  struct sock_filter filter[] = {
      LOAD(arch),
      /* Other ABIs number syscalls differently; nothing in this image uses them. */
      BPF_JUMP(BPF_JMP | BPF_JEQ | BPF_K, AUDIT_ARCH_X86_64, 1, 0),
      RETURN(SECCOMP_RET_KILL_PROCESS),
      LOAD(nr),
      BPF_JUMP(BPF_JMP | BPF_JSET | BPF_K, X32_SYSCALL_BIT, 0, 1),
      DENIED,
      /* Access to another process: attach, memory, descriptors. */
      DENY(SYS_ptrace),
      DENY(SYS_process_vm_readv),
      DENY(SYS_process_vm_writev),
      DENY(SYS_pidfd_getfd),
      /* Executable files outside the noexec mounts. When refused, Chromium uses
       * unlinked files in the job's bounded TMPDIR for shared memory instead. */
      DENY(SYS_memfd_create),
      RETURN(SECCOMP_RET_ALLOW),
  };
  struct sock_fprog program = {.len = sizeof(filter) / sizeof(filter[0]), .filter = filter};
  return (int)syscall(SYS_seccomp, SECCOMP_SET_MODE_FILTER, 0, &program);
}

static int denied(long result) { return result == -1 && errno == EPERM; }

static int check(void) {
  const pid_t absent = 0x7fffffff; /* above the kernel's PID limit */
  return denied(syscall(SYS_ptrace, PTRACE_ATTACH, absent, 0, 0)) &&
         denied(syscall(SYS_process_vm_readv, absent, NULL, 0, NULL, 0, ~0UL)) &&
         denied(syscall(SYS_process_vm_writev, absent, NULL, 0, NULL, 0, ~0UL)) &&
         denied(syscall(SYS_pidfd_getfd, -1, -1, ~0U)) &&
         denied(syscall(SYS_memfd_create, "", ~0U));
}

int main(int argc, char **argv) {
  if (argc == 2 && !strcmp(argv[1], "--check"))
    return check() ? 0 : fail("a denied syscall is reachable");
  if (argc < 2) return fail("no command");
  if (prctl(PR_GET_NO_NEW_PRIVS, 0, 0, 0, 0) != 1) return fail("no-new-privileges is not set");
  if (prctl(PR_GET_SECCOMP, 0, 0, 0, 0) != SECCOMP_MODE_FILTER)
    return fail("the container runtime applied no seccomp filter");
  if (install()) return fail("the filter was rejected");
  if (!check()) return fail("the filter is not effective");
  execvp(argv[1], argv + 1);
  return fail("the command could not start");
}
