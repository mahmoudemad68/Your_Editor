# Independent syscall probe for the render executor (issue #50). Perl ships in the
# pinned Debian base image, so nothing is added to the production image, and the
# result does not rely on the launcher's own --check.
#
#   perl seccomp-probe.pl                 probe the current profile, print JSON
#   perl seccomp-probe.pl --base CMD...   exec CMD under no-new-privs and an
#                                         allow-all filter (host tests only: it
#                                         stands in for the container runtime's)
use strict;
use warnings;
use Errno ();

# linux/amd64 only, like the image.
my %nr = (
    ptrace            => 101,
    prctl             => 157,
    process_vm_readv  => 310,
    process_vm_writev => 311,
    memfd_create      => 319,
    pidfd_open        => 434,
    pidfd_getfd       => 438,
);
my ($ATTACH, $DETACH) = (16, 17);
my ($PR_SET_PTRACER, $PTRACER_ANY) = (0x59616d61, -1);

if (@ARGV && $ARGV[0] eq '--base') {
    shift @ARGV;
    my $allow = pack('SCCL', 0x06, 0, 0, 0x7fff0000);
    my $program = pack('S x6 P', 1, $allow);
    syscall($nr{prctl}, 38, 1, 0, 0, 0) == 0 or die "no-new-privs: $!";
    syscall($nr{prctl}, 22, 2, $program, 0, 0) == 0 or die "seccomp: $!";
    exec { $ARGV[0] } @ARGV or die "exec: $!";
}

sub outcome {
    my ($result) = @_;
    return 'ok' if $result != -1;
    my $code = $! + 0;
    for my $name (qw(EPERM EACCES ESRCH EINVAL ENOSYS EBADF)) {
        return $name if $code == Errno->can($name)->();
    }
    return "errno-$code";
}

sub slurp {
    my ($path) = @_;
    open(my $file, '<', $path) or return '';
    local $/;
    return scalar <$file>;
}

# The target is a sibling of the tracer. It opts out of Yama, so on a host with
# ptrace_scope=1 only a seccomp filter can still refuse the attach.
sub sibling {
    my ($opt_out) = @_;
    pipe(my $ready, my $signal) or die;
    my $pid = fork() // die;
    if (!$pid) {
        syscall($nr{prctl}, $PR_SET_PTRACER, $PTRACER_ANY, 0, 0, 0) if $opt_out;
        syswrite($signal, 'x');
        sleep 30;
        exit 0;
    }
    sysread($ready, my $byte, 1);
    return $pid;
}

sub in_child {
    my ($body) = @_;
    pipe(my $read, my $write) or die;
    my $pid = fork() // die;
    if (!$pid) { syswrite($write, $body->()); exit 0; }
    close $write;
    my $text = do { local $/; <$read> };
    waitpid($pid, 0);
    return $text;
}

our $secret = 'sibling-memory-probe';
my $address = unpack('Q', pack('P', $secret));
my $target = sibling(1);
my $guarded = sibling(0);
my %result;

$result{attachSibling} = in_child(sub {
    my $outcome = outcome(syscall($nr{ptrace}, $ATTACH, $target, 0, 0));
    if ($outcome eq 'ok') {
        waitpid($target, 0);
        syscall($nr{ptrace}, $DETACH, $target, 0, 0);
    }
    return $outcome;
});
for my $call (qw(process_vm_readv process_vm_writev)) {
    $result{$call} = in_child(sub {
        my $buffer = $secret . '';
        my $local = pack('P Q', $buffer, length $secret);
        my $remote = pack('Q Q', $address, length $secret);
        return outcome(syscall($nr{$call}, $target, $local, 1, $remote, 1, 0));
    });
}
$result{pidfd_getfd} = in_child(sub {
    my $pidfd = syscall($nr{pidfd_open}, $target, 0);
    return outcome(syscall($nr{pidfd_getfd}, $pidfd, 0, 0));
});
my $name = 'probe';
$result{memfd_create} = outcome(syscall($nr{memfd_create}, $name, 0));
# MFD_NOEXEC_SEAL: the only way Chromium asks for one.
$result{memfd_create_noexec} = outcome(syscall($nr{memfd_create}, $name, 0x8));

# Not a syscall filter's job: /proc/<pid>/mem is an ordinary open. Recorded, not
# judged here; see docs/contracts/rendering.md.
for my $case (['procMemOptedOut', $target], ['procMemDefault', $guarded]) {
    my ($key, $pid) = @$case;
    $result{$key} = in_child(sub { open(my $f, '+<', "/proc/$pid/mem") ? 'ok' : outcome(-1) });
}
kill 'KILL', $target, $guarded;
waitpid($_, 0) for ($target, $guarded);

my $status = slurp('/proc/self/status');
($result{seccompFilters}) = $status =~ /^Seccomp_filters:\s+(\d+)/m;
($result{noNewPrivs}) = $status =~ /^NoNewPrivs:\s+(\d+)/m;
$result{uid} = "$<";
($result{yamaPtraceScope}) = slurp('/proc/sys/kernel/yama/ptrace_scope') =~ /(\d+)/;
print '{', join(',', map { qq("$_":") . ($result{$_} // 'unknown') . '"' } sort keys %result), "}\n";
