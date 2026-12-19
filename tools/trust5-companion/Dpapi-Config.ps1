param([ValidateSet("protect","unprotect")][string]$Mode)
$ErrorActionPreference = "Stop"
$payload = $env:TRUST5_DPAPI_PAYLOAD
if ([string]::IsNullOrWhiteSpace($payload)) { throw "DPAPI payload is missing." }
$source = @'
using System;
using System.ComponentModel;
using System.Runtime.InteropServices;
public static class Trust5DpapiNative {
    [StructLayout(LayoutKind.Sequential)]
    private struct DATA_BLOB { public int cbData; public IntPtr pbData; }
    [DllImport("crypt32.dll", SetLastError=true, CharSet=CharSet.Unicode)]
    private static extern bool CryptProtectData(ref DATA_BLOB input, string description, IntPtr entropy, IntPtr reserved, IntPtr prompt, int flags, out DATA_BLOB output);
    [DllImport("crypt32.dll", SetLastError=true, CharSet=CharSet.Unicode)]
    private static extern bool CryptUnprotectData(ref DATA_BLOB input, out IntPtr description, IntPtr entropy, IntPtr reserved, IntPtr prompt, int flags, out DATA_BLOB output);
    [DllImport("kernel32.dll", SetLastError=true)]
    private static extern IntPtr LocalFree(IntPtr memory);
    public static byte[] Protect(byte[] value) { return Transform(value, true); }
    public static byte[] Unprotect(byte[] value) { return Transform(value, false); }
    private static byte[] Transform(byte[] value, bool protect) {
        IntPtr inputMemory = Marshal.AllocHGlobal(value.Length);
        Marshal.Copy(value, 0, inputMemory, value.Length);
        DATA_BLOB input = new DATA_BLOB { cbData = value.Length, pbData = inputMemory };
        DATA_BLOB output;
        IntPtr description = IntPtr.Zero;
        try {
            bool ok = protect
                ? CryptProtectData(ref input, "Trust5 Companion configuration", IntPtr.Zero, IntPtr.Zero, IntPtr.Zero, 0, out output)
                : CryptUnprotectData(ref input, out description, IntPtr.Zero, IntPtr.Zero, IntPtr.Zero, 0, out output);
            if (!ok) throw new Win32Exception(Marshal.GetLastWin32Error());
            byte[] result = new byte[output.cbData];
            Marshal.Copy(output.pbData, result, 0, output.cbData);
            LocalFree(output.pbData);
            return result;
        } finally {
            if (description != IntPtr.Zero) LocalFree(description);
            Marshal.FreeHGlobal(inputMemory);
        }
    }
}
'@
Add-Type -TypeDefinition $source -Language CSharp
$inputBytes = [Convert]::FromBase64String($payload)
if ($Mode -eq "protect") { $outputBytes = [Trust5DpapiNative]::Protect($inputBytes) }
else { $outputBytes = [Trust5DpapiNative]::Unprotect($inputBytes) }
[Convert]::ToBase64String($outputBytes)
