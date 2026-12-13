// Read-only, finite host observations. No persistent state or process control.
import { execFileSync } from 'node:child_process';
import { win32 } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';

const MiB = 1024 ** 2;
const natural = n => Number.isSafeInteger(n) && n >= 0;
const positive = n => natural(n) && n > 0;
const invalid = () => { throw new Error('Invalid memory counters'); };

// Keep only aggregate basenames. A large family is a lead to check, never
// proof of ownership, idleness, or a license to stop a process.
function summarize(rows) {
  const groups = new Map();
  for (const { name, bytes } of rows) {
    if (typeof name !== 'string' || !natural(bytes)) continue;
    const image = win32.basename(name).replace(/[\x00-\x1f\x7f]/gu, '').slice(0, 72);
    if (!image) continue;
    const key = image.toLowerCase();
    const item = groups.get(key) ?? { image, count: 0, bytes: 0 };
    item.count++;
    item.bytes += bytes;
    groups.set(key, item);
  }
  const ranked = [...groups.values()].sort((a, b) => b.bytes - a.bytes);
  return ranked.filter(({ image }, i) => i < 10 || /^(git|node|codex|xcodebuildmcp)(\.exe| \(Node\))?$/iu.test(image));
}

export function parseWindows({ availableBytes, commitLimitBytes, committedBytes, processes }) {
  if (!natural(availableBytes) || !positive(commitLimitBytes) || !natural(committedBytes)
      || committedBytes > commitLimitBytes) invalid();
  return { platform: 'win32', availableBytes, commitLimitBytes, committedBytes,
    commitHeadroomBytes: commitLimitBytes - committedBytes,
    metric: 'private', groups: summarize(processes) };
}

export function parseMac({ pressure, vm, swap, total, ps, related = new Set() }) {
  // The sysctl returns dispatch flags, not the kernel's internal enum.
  const level = new Map([['1', 'normal'], ['2', 'warning'], ['4', 'critical']]).get(pressure.trim());
  const pageBytes = Number(vm.match(/page size of (\d+) bytes/u)?.[1]);
  const totalBytes = Number(total.trim());
  const compressedPages = Number(vm.match(/^Pages occupied by compressor:\s*(\d+)\.\s*$/mu)?.[1]);
  const swapouts = Number(vm.match(/^Swapouts:\s*(\d+)\.\s*$/mu)?.[1]);
  const used = swap.match(/\bused\s*=\s*(\d+(?:\.\d+)?)([KMGT])(?:B)?(?:\s|$)/u);
  if (!positive(pageBytes) || !positive(totalBytes) || !natural(compressedPages * pageBytes)
      || !natural(swapouts) || !used) invalid();
  const swapUsedBytes = Math.round(Number(used[1]) * 1024 ** (' KMGT'.indexOf(used[2])));
  if (!natural(swapUsedBytes)) invalid();
  const processes = [];
  const servers = new Set();
  for (const line of ps.split('\n')) {
    const fields = line.match(/^\s*(\d+)\s+(\d+)\s+(\d+)\s+(.+)$/u);
    if (!fields) continue;
    const [, pid, parent, rss, path] = fields;
    // Even ucomm can contain a truncated Node title. Drop its suffix for
    // every Node/npm row before grouping or looking at the helper PID set.
    const runtime = path.trim().match(/^(node|npm)(?:\s|$)/iu)?.[1].toLowerCase();
    const name = runtime && related.has(pid) ? 'XcodeBuildMCP (Node)'
      : runtime ?? win32.basename(path.trim());
    if (/^xcodebuildmcp$/iu.test(name)) servers.add(pid);
    processes.push({ bytes: Number(rss) * 1024, name, parent });
  }
  for (const proc of processes) {
    if (/^node$/iu.test(proc.name) && servers.has(proc.parent)) proc.name = 'XcodeBuildMCP (Node)';
  }
  return { platform: 'darwin', pressure: level ?? 'unknown', totalBytes,
    compressedBytes: compressedPages * pageBytes, swapUsedBytes, swapouts,
    metric: 'rss', groups: summarize(processes) };
}

export function assess(samples, { minAvailableMiB, minCommitMiB } = {}) {
  const platform = samples[0]?.platform;
  const floors = [minAvailableMiB, minCommitMiB].filter(v => v !== undefined);
  const unknown = reason => ({ state: 'unknown', reason });
  if (!samples.length || samples.some(s => s.platform !== platform)) return unknown('inconsistent samples');
  if (floors.some(n => !positive(n) || !positive(n * MiB))) return unknown('invalid floor');
  if (platform === 'win32') {
    if (samples.some(s => !natural(s.availableBytes) || !natural(s.commitHeadroomBytes))) {
      return unknown('missing capacity');
    }
    const low = [];
    if (minAvailableMiB && samples.some(s => s.availableBytes < minAvailableMiB * MiB)) low.push('physical');
    if (minCommitMiB && samples.some(s => s.commitHeadroomBytes < minCommitMiB * MiB)) low.push('commit');
    if (low.length) return { state: 'defer', reason: low.join(' and ') + ' below floor' };
    return floors.length ? { state: 'within', reason: 'requested floors met' }
      : { state: 'observe', reason: 'no workload floors supplied' };
  }
  if (platform !== 'darwin' || floors.length) return unknown('unsupported platform or floor');
  if (samples.some((s, i) => !['normal', 'warning', 'critical'].includes(s.pressure)
      || !natural(s.swapouts) || (i && s.swapouts < samples[i - 1].swapouts))) {
    return unknown('missing pressure or discontinuous swap counter');
  }
  if (samples.some(s => s.pressure !== 'normal')) return { state: 'defer', reason: 'elevated memory pressure' };
  if (samples.at(-1).swapouts > samples[0].swapouts) return { state: 'defer', reason: 'swapouts increased' };
  return { state: 'observe', reason: 'normal pressure' };
}

function read(file, args, timeout = 5000) {
  return execFileSync(file, args, { encoding: 'utf8', windowsHide: true,
    timeout, maxBuffer: 4 * MiB, stdio: ['ignore', 'pipe', 'pipe'], env: { ...process.env, LC_ALL: 'C' } });
}

// One PowerShell process per window, even for multiple samples. No arguments,
// command lines or process identifiers are returned by the collector.
function windowsSamples(count, interval) {
  const executable = win32.join(process.env.SystemRoot, 'System32/WindowsPowerShell/v1.0/powershell.exe');
  const script = `
$ErrorActionPreference = 'Stop'
[Console]::OutputEncoding = [Text.UTF8Encoding]::new($false)
$rows = for ($i = 0; $i -lt ${count}; $i++) {
  if ($i) { Start-Sleep -Milliseconds ${interval} }
  $mem = Get-CimInstance Win32_PerfRawData_PerfOS_Memory -Property AvailableBytes,CommittedBytes,CommitLimit
  $images = Get-CimInstance Win32_Process -Property Name,PrivatePageCount,ProcessId
  $related = @(Get-CimInstance Win32_Process -Filter "Name='node.exe' AND CommandLine LIKE '%xcodebuildmcp%'" -Property ProcessId |
    ForEach-Object { $_.ProcessId })
  [pscustomobject]@{
    availableBytes = $mem.AvailableBytes
    committedBytes = $mem.CommittedBytes
    commitLimitBytes = $mem.CommitLimit
    processes = @(foreach ($image in $images) {
      $label = $image.Name
      if ($label -eq 'node.exe' -and $image.ProcessId -in $related) { $label = 'XcodeBuildMCP (Node)' }
      [pscustomobject]@{name=$label; bytes=$image.PrivatePageCount}
    })
  }
}
ConvertTo-Json -InputObject @($rows) -Depth 5 -Compress`;
  const raw = read(executable, ['-NoProfile', '-NonInteractive', '-Command', script], 12000 + count * (interval + 1500));
  const samples = JSON.parse(raw);
  if (!Array.isArray(samples) || samples.length !== count) invalid();
  return samples.map(parseWindows);
}

// Keep the match inside pgrep. Only numeric IDs reach the collector.
// Matching is diagnostic only, never proof of ownership or activity.
function macHelpers() {
  try {
    const ids = read('/usr/bin/pgrep', ['-if', 'xcodebuildmcp']);
    return new Set(ids.trim().split(/\s+/u).filter(id => /^\d+$/u.test(id)));
  } catch (error) {
    if (error.status === 1) return new Set(); // no matches
    throw error;
  }
}

async function collect(count, interval) {
  if (process.platform === 'win32') return windowsSamples(count, interval);
  if (process.platform !== 'darwin') return [];
  const sysctl = key => read('/usr/sbin/sysctl', ['-n', key]);
  const total = sysctl('hw.memsize');
  const samples = [];
  for (let i = 0; i < count; i++) {
    if (i) await delay(interval);
    samples.push(parseMac({ total, pressure: sysctl('kern.memorystatus_vm_pressure_level'),
      vm: read('/usr/bin/vm_stat', []), swap: sysctl('vm.swapusage'),
      related: macHelpers(), ps: read('/bin/ps', ['-axo', 'pid=,ppid=,rss=,ucomm=']) }));
  }
  return samples;
}

const usage = 'agent-os memory [--json] [--samples 1..10] [--interval-ms 100..2000] [--min-available-mib N] [--min-commit-mib N]';
function options(args) {
  const map = new Map();
  for (let i = 0; i < args.length; i++) {
    const key = args[i];
    if (map.has(key)) invalid();
    if (key === '--json') { map.set(key, true); continue; }
    if (!['--samples', '--interval-ms', '--min-available-mib', '--min-commit-mib'].includes(key)) invalid();
    const literal = args[++i];
    if (!/^[1-9]\d{0,9}$/u.test(literal) || !positive(Number(literal) * MiB)) invalid();
    map.set(key, Number(literal));
  }
  const count = map.get('--samples') ?? 1;
  const interval = map.get('--interval-ms') ?? 500;
  if (count > 10 || interval < 100 || interval > 2000) invalid();
  return { count, interval, minAvailableMiB: map.get('--min-available-mib'), minCommitMiB: map.get('--min-commit-mib') };
}

function describe(report) {
  const mib = bytes => Math.floor(bytes / MiB) + ' MiB';
  const lines = [report.state + ' — ' + report.reason];
  for (const s of report.samples) {
    lines.push(s.platform === 'win32'
      ? 'Available ' + mib(s.availableBytes) + ', commit headroom ' + mib(s.commitHeadroomBytes)
      : 'Pressure ' + s.pressure + ', compressed ' + mib(s.compressedBytes) +
        ', swap used ' + mib(s.swapUsedBytes) + ', swapouts ' + s.swapouts);
  }
  const last = report.samples.at(-1);
  if (last) lines.push('Last sample by ' + last.metric + ' bytes (group totals)',
    ...last.groups.map(g => '  ' + g.image + ' × ' + g.count + '  ' + mib(g.bytes)));
  if (last?.groups.some(g => /^xcodebuildmcp/iu.test(g.image) && g.count > 1)) {
    lines.push('Check repeated XcodeBuildMCP helpers across sessions and plugin catalogs. Counts can include launchers.');
  }
  lines.push('Recheck at launch. Retain project limits and verify ownership before cleanup.');
  return lines.join('\n');
}

export async function memory(args) {
  if (args.length === 1 && args[0] === '--help') { console.log(usage); return 0; }
  let plan;
  const report = { platform: process.platform, samples: [] };
  try {
    plan = options(args);
    report.request = plan;
    report.samples = await collect(plan.count, plan.interval);
    Object.assign(report, assess(report.samples, plan));
  } catch {
    // Never relay command text, paths or native stderr to shared logs.
    report.state = 'unknown';
    report.reason = plan ? 'host counters unavailable or malformed' : usage;
  }
  console.log(args.includes('--json') ? JSON.stringify(report) : describe(report));
  return { observe: 0, within: 0, defer: 75, unknown: 2 }[report.state];
}
