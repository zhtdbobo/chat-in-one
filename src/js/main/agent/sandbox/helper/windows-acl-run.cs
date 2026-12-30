// chat-in-one v2.3 M4: Windows sandbox helper (windows-acl-run).
//
// Runs a command under a WRITE_RESTRICTED restricted token with Low integrity
// level and per-workspace / per-temp capability SIDs:
//   - workspace-write: the workspace root (and optional extra roots) receive a
//     standing grant for the deterministic workspace SID; a private temp
//     directory receives a revocable grant for its own SID; every granted
//     directory is Low-labeled and denies world FILE_DELETE_CHILD.
//   - read-only: no capability SID is granted; the restricting list only
//     carries the keep-alive group (logon SID + Everyone), so writes are denied
//     while reads stay unrestricted (documented partial boundary).
//
// The helper never spawns the child unrestricted: any Win32 failure prints
// `windows-acl-run: <detail>` to stderr and exits 127 (runner_error).
//
// Build: csc.exe /nologo /optimize+ /target:exe /out:windows-acl-run.exe windows-acl-run.cs
// (C# 5 compatible: no string interpolation / ?. / expression-bodied members.)

using System;
using System.Collections.Generic;
using System.IO;
using System.Runtime.InteropServices;
using System.Text;

internal static class WindowsAclRun
{
    const int ExitRunnerError = 127;
    const string RunnerSignature = "windows-acl-run";

    // ---- Win32 constants -------------------------------------------------
    const uint PROCESS_QUERY_INFORMATION = 0x0400;
    const uint TOKEN_ASSIGN_PRIMARY = 0x0001;
    const uint TOKEN_DUPLICATE = 0x0002;
    const uint TOKEN_QUERY = 0x0008;
    const uint TOKEN_ADJUST_DEFAULT = 0x0080;
    const uint SE_GROUP_LOGON_ID = 0xC0000000;
    const uint STANDARD_RIGHTS_WRITE = 0x00020000;
    const uint FILE_GENERIC_WRITE = 0x00120116;
    const uint DELETE = 0x00010000;
    const uint FILE_DELETE_CHILD = 0x0040;
    const uint GRANT_MASK = (FILE_GENERIC_WRITE | DELETE | FILE_DELETE_CHILD) & ~STANDARD_RIGHTS_WRITE;
    const uint FILE_ALL_ACCESS = 0x001F01FF;
    const uint DISABLE_MAX_PRIVILEGE = 0x1;
    const uint WRITE_RESTRICTED = 0x8;
    const int TokenGroups = 2;
    const int TokenDefaultDacl = 6;
    const int TokenIntegrityLevel = 25;
    const uint SE_GROUP_INTEGRITY = 0x20;
    const uint DACL_SECURITY_INFORMATION = 0x00000004;
    const uint LABEL_SECURITY_INFORMATION = 0x00000010;
    const uint SYSTEM_MANDATORY_LABEL_NO_WRITE_UP = 0x00000001;
    const uint ACL_REVISION = 2;
    const int SE_FILE_OBJECT = 1;
    const uint GRANT_ACCESS = 1;
    const uint DENY_ACCESS = 3;
    const uint REVOKE_ACCESS = 4;
    const uint SUB_CONTAINERS_AND_OBJECTS_INHERIT = 0x3;
    const uint CONTAINER_INHERIT_ACE = 0x2;
    const int TRUSTEE_IS_SID = 0;
    const int TRUSTEE_IS_UNKNOWN = 0;
    const uint ACE_TYPE_ALLOW = 0;
    const uint ACE_TYPE_DENY = 1;
    const uint ACE_TYPE_MANDATORY_LABEL = 0x11;
    const uint HANDLE_FLAG_INHERIT = 0x1;
    const uint CREATE_SUSPENDED = 0x4;
    const int STARTF_USESHOWWINDOW = 0x1;
    const int STARTF_USESTDHANDLES = 0x100;
    const short SW_HIDE = 0;
    const int STD_INPUT_HANDLE = -10;
    const int STD_OUTPUT_HANDLE = -11;
    const int STD_ERROR_HANDLE = -12;
    const uint JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE = 0x2000;
    const uint JOB_OBJECT_LIMIT_BREAKAWAY_OK = 0x0800;
    const int JobObjectExtendedLimitInformation = 9;
    const int JOBOBJECT_EXTENDED_LIMIT_SIZE = 144;
    const int JOBOBJECT_EXTENDED_LIMIT_FLAGS_OFFSET = 16;
    const uint GENERIC_READ = 0x80000000;
    const uint GENERIC_WRITE = 0x40000000;
    const uint FILE_SHARE_READ = 0x1;
    const uint FILE_SHARE_WRITE = 0x2;
    const uint OPEN_EXISTING = 3;
    const uint INFINITE = 0xFFFFFFFF;
    const int MAX_ACE_SCAN = 4096;

    // ---- Native structs --------------------------------------------------
    [StructLayout(LayoutKind.Sequential)]
    struct TRUSTEE_W
    {
        public IntPtr pMultipleTrustee;
        public int MultipleTrusteeOperation;
        public int TrusteeForm;
        public int TrusteeType;
        public IntPtr ptstrName;
    }

    [StructLayout(LayoutKind.Sequential)]
    struct EXPLICIT_ACCESS_W
    {
        public uint grfAccessPermissions;
        public uint grfAccessMode;
        public uint grfInheritance;
        public TRUSTEE_W Trustee;
    }

    [StructLayout(LayoutKind.Sequential, CharSet = CharSet.Unicode)]
    struct STARTUPINFOW
    {
        public int cb;
        public IntPtr lpReserved;
        public IntPtr lpDesktop;
        public IntPtr lpTitle;
        public int dwX;
        public int dwY;
        public int dwXSize;
        public int dwYSize;
        public int dwXCountChars;
        public int dwYCountChars;
        public int dwFillAttribute;
        public int dwFlags;
        public short wShowWindow;
        public short cbReserved2;
        public IntPtr lpReserved2;
        public IntPtr hStdInput;
        public IntPtr hStdOutput;
        public IntPtr hStdError;
    }

    [StructLayout(LayoutKind.Sequential)]
    struct PROCESS_INFORMATION
    {
        public IntPtr hProcess;
        public IntPtr hThread;
        public int dwProcessId;
        public int dwThreadId;
    }

    // ---- P/Invoke --------------------------------------------------------
    [DllImport("kernel32.dll", SetLastError = true)]
    static extern IntPtr GetCurrentProcess();
    [DllImport("kernel32.dll", SetLastError = true)]
    static extern uint GetCurrentProcessId();
    [DllImport("kernel32.dll", SetLastError = true)]
    static extern IntPtr OpenProcess(uint dwDesiredAccess, bool bInheritHandle, uint dwProcessId);
    [DllImport("kernel32.dll", SetLastError = true)]
    static extern bool CloseHandle(IntPtr hObject);
    [DllImport("kernel32.dll", SetLastError = true)]
    static extern IntPtr GetStdHandle(int nStdHandle);
    [DllImport("kernel32.dll", SetLastError = true)]
    static extern bool SetHandleInformation(IntPtr hObject, uint dwMask, uint dwFlags);
    [DllImport("kernel32.dll", SetLastError = true, CharSet = CharSet.Unicode)]
    static extern IntPtr CreateFileW(string lpFileName, uint dwDesiredAccess, uint dwShareMode, IntPtr lpSecurityAttributes, uint dwCreationDisposition, uint dwFlagsAndAttributes, IntPtr hTemplateFile);
    [DllImport("kernel32.dll", SetLastError = true)]
    static extern uint WaitForSingleObject(IntPtr hHandle, uint dwMilliseconds);
    [DllImport("kernel32.dll", SetLastError = true)]
    static extern bool GetExitCodeProcess(IntPtr hProcess, out uint lpExitCode);
    [DllImport("kernel32.dll", SetLastError = true)]
    static extern bool TerminateProcess(IntPtr hProcess, uint uExitCode);
    [DllImport("kernel32.dll", SetLastError = true, CharSet = CharSet.Unicode)]
    static extern IntPtr CreateJobObjectW(IntPtr lpJobAttributes, string lpName);
    [DllImport("kernel32.dll", SetLastError = true)]
    static extern bool SetInformationJobObject(IntPtr hJob, int JobObjectInfoClass, IntPtr lpJobObjectInfo, uint cbJobObjectInfoLength);
    [DllImport("kernel32.dll", SetLastError = true)]
    static extern bool AssignProcessToJobObject(IntPtr hJob, IntPtr hProcess);
    [DllImport("kernel32.dll", SetLastError = true)]
    static extern uint ResumeThread(IntPtr hThread);
    [DllImport("kernel32.dll", SetLastError = true)]
    static extern bool SetConsoleCtrlHandler(IntPtr HandlerRoutine, bool Add);

    [DllImport("advapi32.dll", SetLastError = true)]
    static extern bool OpenProcessToken(IntPtr ProcessHandle, uint DesiredAccess, out IntPtr TokenHandle);
    [DllImport("advapi32.dll", SetLastError = true)]
    static extern bool GetTokenInformation(IntPtr TokenHandle, int TokenInformationClass, IntPtr TokenInformation, uint TokenInformationLength, out uint ReturnLength);
    [DllImport("advapi32.dll", SetLastError = true)]
    static extern bool SetTokenInformation(IntPtr TokenHandle, int TokenInformationClass, IntPtr TokenInformation, uint TokenInformationLength);
    [DllImport("advapi32.dll", SetLastError = true)]
    static extern bool CreateRestrictedToken(IntPtr ExistingTokenHandle, uint Flags, uint DisableSidCount, IntPtr SidsToDisable, uint DeletePrivilegeCount, IntPtr PrivilegesToDelete, uint RestrictedSidCount, IntPtr SidsToRestrict, out IntPtr NewTokenHandle);
    [DllImport("advapi32.dll", SetLastError = true, CharSet = CharSet.Unicode)]
    static extern bool ConvertStringSidToSidW(string StringSid, out IntPtr Sid);
    [DllImport("advapi32.dll", SetLastError = true)]
    static extern uint GetLengthSid(IntPtr pSid);
    [DllImport("advapi32.dll", SetLastError = true)]
    static extern bool CopySid(uint nDestinationSidLength, IntPtr pDestinationSid, IntPtr pSourceSid);
    [DllImport("advapi32.dll", SetLastError = true)]
    static extern bool EqualSid(IntPtr pSid1, IntPtr pSid2);

    [DllImport("advapi32.dll", SetLastError = true, CharSet = CharSet.Unicode)]
    static extern uint GetNamedSecurityInfoW(string pObjectName, int ObjectType, uint SecurityInfo, out IntPtr ppsidOwner, out IntPtr ppsidGroup, out IntPtr ppDacl, out IntPtr ppSacl, out IntPtr ppSecurityDescriptor);
    [DllImport("advapi32.dll", SetLastError = true, CharSet = CharSet.Unicode)]
    static extern uint SetNamedSecurityInfoW(string pObjectName, int ObjectType, uint SecurityInfo, IntPtr psidOwner, IntPtr psidGroup, IntPtr pDacl, IntPtr pSacl);
    [DllImport("advapi32.dll", SetLastError = true, CharSet = CharSet.Unicode)]
    static extern uint SetEntriesInAclW(uint cCountOfExplicitEntries, [In] EXPLICIT_ACCESS_W[] pListOfExplicitEntries, IntPtr OldAcl, out IntPtr NewAcl);
    [DllImport("advapi32.dll", SetLastError = true)]
    static extern bool InitializeAcl(IntPtr pAcl, uint nAclLength, uint dwAclRevision);
    [DllImport("advapi32.dll", SetLastError = true)]
    static extern bool AddMandatoryAce(IntPtr pAcl, uint dwAceRevision, uint AceFlags, uint MandatoryPolicy, IntPtr pLabelSid);
    [DllImport("kernel32.dll", SetLastError = true)]
    static extern IntPtr LocalFree(IntPtr hMem);

    [DllImport("advapi32.dll", SetLastError = true, CharSet = CharSet.Unicode)]
    static extern bool CreateProcessAsUserW(
        IntPtr hToken,
        string lpApplicationName,
        StringBuilder lpCommandLine,
        IntPtr lpProcessAttributes,
        IntPtr lpThreadAttributes,
        bool bInheritHandles,
        uint dwCreationFlags,
        IntPtr lpEnvironment,
        string lpCurrentDirectory,
        ref STARTUPINFOW lpStartupInfo,
        out PROCESS_INFORMATION lpProcessInformation);

    // ---- Managed helper state -------------------------------------------
    static readonly List<IntPtr> Allocated = new List<IntPtr>();

    static IntPtr Alloc(int size)
    {
        IntPtr p = Marshal.AllocHGlobal(size);
        Allocated.Add(p);
        return p;
    }

    static void FreeAll()
    {
        for (int i = 0; i < Allocated.Count; i++)
        {
            try { Marshal.FreeHGlobal(Allocated[i]); } catch (Exception) { }
        }
        Allocated.Clear();
    }

    static void Fail(string message)
    {
        Console.Error.WriteLine(RunnerSignature + ": " + message);
        Environment.Exit(ExitRunnerError);
    }

    static int LastError()
    {
        return Marshal.GetLastWin32Error();
    }

    static string FormatWin32(int code)
    {
        return "Win32 " + code.ToString();
    }

    static string DecodeUtf8(string value)
    {
        return Encoding.UTF8.GetString(Convert.FromBase64String(value));
    }

    static string DecodeUtf16(string value)
    {
        return Encoding.Unicode.GetString(Convert.FromBase64String(value));
    }

    static IntPtr SidFromString(string sid)
    {
        IntPtr p;
        if (!ConvertStringSidToSidW(sid, out p) || p == IntPtr.Zero)
        {
            throw new Exception("ConvertStringSidToSidW failed for " + sid + " (" + FormatWin32(LastError()) + ")");
        }
        Allocated.Add(p);
        return p;
    }

    static IntPtr CopySidFrom(IntPtr source)
    {
        uint length = GetLengthSid(source);
        if (length == 0) throw new Exception("GetLengthSid failed (" + FormatWin32(LastError()) + ")");
        IntPtr copy = Alloc((int)length);
        if (!CopySid(length, copy, source)) throw new Exception("CopySid failed (" + FormatWin32(LastError()) + ")");
        return copy;
    }

    // ---- ACL / label helpers --------------------------------------------
    static bool HasAce(IntPtr acl, uint aceType, uint flags, uint mask, IntPtr sid)
    {
        if (acl == IntPtr.Zero) return false;
        int aclSize = Marshal.ReadInt16(acl, 2) & 0xFFFF;
        int aceCount = Marshal.ReadInt16(acl, 4) & 0xFFFF;
        if (aclSize < 8 || aclSize > 1048576 || aceCount > MAX_ACE_SCAN) return false;
        int offset = 8;
        for (int i = 0; i < aceCount; i++)
        {
            if (offset + 4 > aclSize) return false;
            int aceSize = Marshal.ReadInt16(acl, offset + 2) & 0xFFFF;
            if (aceSize < 8 || offset + aceSize > aclSize) return false;
            byte type = Marshal.ReadByte(acl, offset);
            byte aceFlags = Marshal.ReadByte(acl, offset + 1);
            uint aceMask = (uint)Marshal.ReadInt32(acl, offset + 4);
            if (type == aceType && aceFlags == flags && aceMask == mask)
            {
                if (EqualSid(new IntPtr(acl.ToInt64() + offset + 8), sid)) return true;
            }
            offset += aceSize;
        }
        return false;
    }

    static bool HasForeignGrant(IntPtr acl, IntPtr sid)
    {
        if (acl == IntPtr.Zero) return false;
        int aclSize = Marshal.ReadInt16(acl, 2) & 0xFFFF;
        int aceCount = Marshal.ReadInt16(acl, 4) & 0xFFFF;
        if (aclSize < 8 || aclSize > 1048576 || aceCount > MAX_ACE_SCAN) return true;
        int offset = 8;
        for (int i = 0; i < aceCount; i++)
        {
            if (offset + 4 > aclSize) return true;
            int aceSize = Marshal.ReadInt16(acl, offset + 2) & 0xFFFF;
            if (aceSize < 8 || offset + aceSize > aclSize) return true;
            byte type = Marshal.ReadByte(acl, offset);
            uint aceMask = (uint)Marshal.ReadInt32(acl, offset + 4);
            if (type == ACE_TYPE_ALLOW && aceMask == GRANT_MASK)
            {
                if (!EqualSid(new IntPtr(acl.ToInt64() + offset + 8), sid)) return true;
            }
            offset += aceSize;
        }
        return false;
    }

    struct SecuritySnapshot
    {
        public IntPtr Dacl;
        public IntPtr LabelAcl;
        public IntPtr Descriptor;
    }

    static SecuritySnapshot ReadSecurity(string path)
    {
        IntPtr owner, group, dacl, sacl, descriptor;
        uint result = GetNamedSecurityInfoW(path, SE_FILE_OBJECT, DACL_SECURITY_INFORMATION | LABEL_SECURITY_INFORMATION, out owner, out group, out dacl, out sacl, out descriptor);
        if (result != 0) throw new Exception("GetNamedSecurityInfoW(" + path + ") failed (" + FormatWin32((int)result) + ")");
        SecuritySnapshot snap;
        snap.Dacl = dacl;
        snap.LabelAcl = sacl;
        snap.Descriptor = descriptor;
        return snap;
    }

    static void FreeSnapshot(SecuritySnapshot snap)
    {
        if (snap.Descriptor != IntPtr.Zero) LocalFree(snap.Descriptor);
    }

    static IntPtr BuildLowLabelAcl(IntPtr lowLabelSid)
    {
        uint sidLength = GetLengthSid(lowLabelSid);
        if (sidLength == 0) throw new Exception("GetLengthSid(Low label) failed (" + FormatWin32(LastError()) + ")");
        uint aclLength = 8 + 8 + sidLength;
        IntPtr acl = Marshal.AllocHGlobal((int)aclLength);
        if (!InitializeAcl(acl, aclLength, ACL_REVISION))
        {
            int code = LastError();
            Marshal.FreeHGlobal(acl);
            throw new Exception("InitializeAcl failed (" + FormatWin32(code) + ")");
        }
        if (!AddMandatoryAce(acl, ACL_REVISION, SUB_CONTAINERS_AND_OBJECTS_INHERIT, SYSTEM_MANDATORY_LABEL_NO_WRITE_UP, lowLabelSid))
        {
            int code = LastError();
            Marshal.FreeHGlobal(acl);
            throw new Exception("AddMandatoryAce failed (" + FormatWin32(code) + ")");
        }
        return acl;
    }

    static EXPLICIT_ACCESS_W MakeEntry(IntPtr sid, uint mode, uint mask, uint inheritance)
    {
        EXPLICIT_ACCESS_W entry = new EXPLICIT_ACCESS_W();
        entry.grfAccessPermissions = mask;
        entry.grfAccessMode = mode;
        entry.grfInheritance = inheritance;
        entry.Trustee.pMultipleTrustee = IntPtr.Zero;
        entry.Trustee.MultipleTrusteeOperation = 0;
        entry.Trustee.TrusteeForm = TRUSTEE_IS_SID;
        entry.Trustee.TrusteeType = TRUSTEE_IS_UNKNOWN;
        entry.Trustee.ptstrName = sid;
        return entry;
    }

    // DACL and mandatory integrity label are written separately: a non-elevated
    // user can have WRITE_DAC (via owner right) without WRITE_OWNER / label rights
    // (e.g. folders under D:\Program with Authenticated Users Modify). Label write
    // failures return their Win32 status code instead of crashing the helper.
    static uint ApplyDaclOnly(string path, EXPLICIT_ACCESS_W[] entries, IntPtr oldDacl)
    {
        IntPtr newDacl;
        uint mergeResult = SetEntriesInAclW((uint)entries.Length, entries, oldDacl, out newDacl);
        if (mergeResult != 0) throw new Exception("SetEntriesInAclW(" + path + ") failed (" + FormatWin32((int)mergeResult) + ")");
        try
        {
            return SetNamedSecurityInfoW(path, SE_FILE_OBJECT, DACL_SECURITY_INFORMATION, IntPtr.Zero, IntPtr.Zero, newDacl, IntPtr.Zero);
        }
        finally
        {
            if (newDacl != IntPtr.Zero) LocalFree(newDacl);
        }
    }

    static uint ApplyLabelOnly(string path, IntPtr labelAcl)
    {
        return SetNamedSecurityInfoW(path, SE_FILE_OBJECT, LABEL_SECURITY_INFORMATION, IntPtr.Zero, IntPtr.Zero, IntPtr.Zero, labelAcl);
    }

    // Returns true when Low integrity label is present/applied; false when label
    // could not be set (typically Win32 5 / 1314 on non-Full-Control folders).
    // DACL grant + deny ACEs still apply (or throw for genuine DACL failure).
    static bool GrantWrite(string path, IntPtr sid, IntPtr lowLabelSid, IntPtr worldSid)
    {
        if (!Directory.Exists(path)) throw new Exception("writable root is not an existing directory: " + path);
        SecuritySnapshot snap = ReadSecurity(path);
        try
        {
            bool hasGrant = HasAce(snap.Dacl, ACE_TYPE_ALLOW, SUB_CONTAINERS_AND_OBJECTS_INHERIT, GRANT_MASK, sid);
            bool hasDeny = HasAce(snap.Dacl, ACE_TYPE_DENY, CONTAINER_INHERIT_ACE, FILE_DELETE_CHILD, worldSid);
            bool hasLabel = HasAce(snap.LabelAcl, ACE_TYPE_MANDATORY_LABEL, SUB_CONTAINERS_AND_OBJECTS_INHERIT, SYSTEM_MANDATORY_LABEL_NO_WRITE_UP, lowLabelSid);
            if (!hasGrant || !hasDeny)
            {
                EXPLICIT_ACCESS_W[] entries = new EXPLICIT_ACCESS_W[2];
                entries[0] = MakeEntry(worldSid, DENY_ACCESS, FILE_DELETE_CHILD, CONTAINER_INHERIT_ACE);
                entries[1] = MakeEntry(sid, GRANT_ACCESS, GRANT_MASK, SUB_CONTAINERS_AND_OBJECTS_INHERIT);
                uint daclCode = ApplyDaclOnly(path, entries, snap.Dacl);
                if (daclCode != 0) throw new Exception("SetNamedSecurityInfoW(" + path + ") failed (" + FormatWin32((int)daclCode) + ")");
            }
            if (hasLabel) return true;
            IntPtr labelAcl = BuildLowLabelAcl(lowLabelSid);
            try
            {
                uint labelCode = ApplyLabelOnly(path, labelAcl);
                return labelCode == 0;
            }
            finally { Marshal.FreeHGlobal(labelAcl); }
        }
        finally
        {
            FreeSnapshot(snap);
        }
    }

    static bool RevokeWrite(string path, IntPtr sid)
    {
        SecuritySnapshot snap = ReadSecurity(path);
        try
        {
            if (snap.Dacl == IntPtr.Zero) return false;
            bool keepLabel = HasForeignGrant(snap.Dacl, sid);
            EXPLICIT_ACCESS_W[] entries = new EXPLICIT_ACCESS_W[1];
            entries[0] = MakeEntry(sid, REVOKE_ACCESS, 0, SUB_CONTAINERS_AND_OBJECTS_INHERIT);
            uint daclCode = ApplyDaclOnly(path, entries, snap.Dacl);
            if (daclCode != 0) throw new Exception("SetNamedSecurityInfoW(" + path + ") failed (" + FormatWin32((int)daclCode) + ")");
            if (!keepLabel) ApplyLabelOnly(path, IntPtr.Zero); // best-effort label cleanup
            return true;
        }
        finally
        {
            FreeSnapshot(snap);
        }
    }

    // ---- Token helpers ---------------------------------------------------
    static IntPtr OpenCurrentToken()
    {
        IntPtr process = OpenProcess(PROCESS_QUERY_INFORMATION, false, GetCurrentProcessId());
        if (process == IntPtr.Zero) throw new Exception("OpenProcess failed (" + FormatWin32(LastError()) + ")");
        try
        {
            IntPtr token;
            uint access = TOKEN_QUERY | TOKEN_DUPLICATE | TOKEN_ADJUST_DEFAULT | TOKEN_ASSIGN_PRIMARY;
            if (!OpenProcessToken(process, access, out token) || token == IntPtr.Zero)
            {
                throw new Exception("OpenProcessToken failed (" + FormatWin32(LastError()) + ")");
            }
            return token;
        }
        finally
        {
            CloseHandle(process);
        }
    }

    static IntPtr FindLogonSid(IntPtr token)
    {
        uint needed;
        GetTokenInformation(token, TokenGroups, IntPtr.Zero, 0, out needed);
        if (needed == 0) throw new Exception("GetTokenInformation(TokenGroups size) failed (" + FormatWin32(LastError()) + ")");
        IntPtr buffer = Alloc((int)needed);
        uint returned;
        if (!GetTokenInformation(token, TokenGroups, buffer, needed, out returned))
        {
            throw new Exception("GetTokenInformation(TokenGroups) failed (" + FormatWin32(LastError()) + ")");
        }
        int count = Marshal.ReadInt32(buffer, 0);
        if (count < 0 || count > 1024) throw new Exception("implausible TokenGroups count " + count);
        for (int i = 0; i < count; i++)
        {
            int offset = 8 + i * 16;
            IntPtr sid = Marshal.ReadIntPtr(buffer, offset);
            uint attributes = (uint)Marshal.ReadInt32(buffer, offset + 8);
            if (sid != IntPtr.Zero && (attributes & SE_GROUP_LOGON_ID) == SE_GROUP_LOGON_ID)
            {
                return CopySidFrom(sid);
            }
        }
        throw new Exception("no logon SID found among token groups");
    }

    static void RestrictTokenIntegrity(IntPtr token, IntPtr lowLabelSid)
    {
        uint sidLength = GetLengthSid(lowLabelSid);
        if (sidLength == 0) throw new Exception("GetLengthSid failed (" + FormatWin32(LastError()) + ")");
        int size = 16 + (int)sidLength;
        IntPtr info = Alloc(size);
        for (int i = 0; i < size; i++) Marshal.WriteByte(info, i, 0);
        Marshal.WriteIntPtr(info, 0, new IntPtr(info.ToInt64() + 16));
        Marshal.WriteInt32(info, 8, (int)SE_GROUP_INTEGRITY);
        byte[] sidBytes = new byte[sidLength];
        Marshal.Copy(lowLabelSid, sidBytes, 0, (int)sidLength);
        Marshal.Copy(sidBytes, 0, new IntPtr(info.ToInt64() + 16), (int)sidLength);
        if (!SetTokenInformation(token, TokenIntegrityLevel, info, (uint)size))
        {
            throw new Exception("SetTokenInformation(TokenIntegrityLevel) failed (" + FormatWin32(LastError()) + ")");
        }
    }

    static void GrantTokenDefaultDacl(IntPtr token, IntPtr sid)
    {
        uint needed;
        GetTokenInformation(token, TokenDefaultDacl, IntPtr.Zero, 0, out needed);
        if (needed == 0) throw new Exception("GetTokenInformation(TokenDefaultDacl size) failed (" + FormatWin32(LastError()) + ")");
        IntPtr buffer = Alloc((int)needed);
        uint returned;
        if (!GetTokenInformation(token, TokenDefaultDacl, buffer, needed, out returned))
        {
            throw new Exception("GetTokenInformation(TokenDefaultDacl) failed (" + FormatWin32(LastError()) + ")");
        }
        IntPtr currentDacl = Marshal.ReadIntPtr(buffer, 0);
        if (currentDacl == IntPtr.Zero) throw new Exception("token carries no default DACL to extend");
        EXPLICIT_ACCESS_W[] entries = new EXPLICIT_ACCESS_W[1];
        entries[0] = MakeEntry(sid, GRANT_ACCESS, FILE_ALL_ACCESS, SUB_CONTAINERS_AND_OBJECTS_INHERIT);
        IntPtr newDacl;
        uint mergeResult = SetEntriesInAclW(1, entries, currentDacl, out newDacl);
        if (mergeResult != 0) throw new Exception("SetEntriesInAclW(default DACL) failed (" + FormatWin32((int)mergeResult) + ")");
        try
        {
            IntPtr info = Alloc(8);
            Marshal.WriteIntPtr(info, 0, newDacl);
            if (!SetTokenInformation(token, TokenDefaultDacl, info, 8))
            {
                throw new Exception("SetTokenInformation(TokenDefaultDacl) failed (" + FormatWin32(LastError()) + ")");
            }
        }
        finally
        {
            LocalFree(newDacl);
        }
    }

    static IntPtr CreateRestricted(IntPtr currentToken, List<IntPtr> restrictingSids)
    {
        // SidsToRestrict is PSID_AND_ATTRIBUTES: 16-byte stride on x64
        // (Sid pointer at offset 0, Attributes at offset 8).
        int stride = IntPtr.Size + 8;
        if (IntPtr.Size == 8) stride = 16;
        IntPtr sids = Alloc(stride * restrictingSids.Count);
        for (int i = 0; i < restrictingSids.Count; i++)
        {
            Marshal.WriteIntPtr(sids, i * stride, restrictingSids[i]);
            Marshal.WriteInt32(sids, i * stride + IntPtr.Size, 0);
        }
        IntPtr newToken;
        if (!CreateRestrictedToken(currentToken, DISABLE_MAX_PRIVILEGE | WRITE_RESTRICTED, 0, IntPtr.Zero, 0, IntPtr.Zero, (uint)restrictingSids.Count, sids, out newToken) || newToken == IntPtr.Zero)
        {
            throw new Exception("CreateRestrictedToken failed (" + FormatWin32(LastError()) + ")");
        }
        return newToken;
    }

    // ---- Process creation ------------------------------------------------
    static IntPtr CreateKillOnCloseJob()
    {
        IntPtr job = CreateJobObjectW(IntPtr.Zero, null);
        if (job == IntPtr.Zero) throw new Exception("CreateJobObjectW failed (" + FormatWin32(LastError()) + ")");
        IntPtr info = Alloc(JOBOBJECT_EXTENDED_LIMIT_SIZE);
        for (int i = 0; i < JOBOBJECT_EXTENDED_LIMIT_SIZE; i++) Marshal.WriteByte(info, i, 0);
        Marshal.WriteInt32(info, JOBOBJECT_EXTENDED_LIMIT_FLAGS_OFFSET, unchecked((int)(JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE | JOB_OBJECT_LIMIT_BREAKAWAY_OK)));
        if (!SetInformationJobObject(job, JobObjectExtendedLimitInformation, info, (uint)JOBOBJECT_EXTENDED_LIMIT_SIZE))
        {
            int code = LastError();
            CloseHandle(job);
            throw new Exception("SetInformationJobObject failed (" + FormatWin32(code) + ")");
        }
        return job;
    }

    static IntPtr PrepareStdHandle(int which, bool forInput)
    {
        IntPtr handle = GetStdHandle(which);
        if (handle == IntPtr.Zero || handle == new IntPtr(-1))
        {
            uint access = forInput ? GENERIC_READ : GENERIC_WRITE;
            handle = CreateFileW("NUL", access, FILE_SHARE_READ | FILE_SHARE_WRITE, IntPtr.Zero, OPEN_EXISTING, 0, IntPtr.Zero);
            if (handle == IntPtr.Zero || handle == new IntPtr(-1))
            {
                throw new Exception("CreateFileW(NUL) failed (" + FormatWin32(LastError()) + ")");
            }
        }
        if (!SetHandleInformation(handle, HANDLE_FLAG_INHERIT, HANDLE_FLAG_INHERIT))
        {
            throw new Exception("SetHandleInformation failed (" + FormatWin32(LastError()) + ")");
        }
        return handle;
    }

    static uint RunChild(IntPtr token, string commandLine, string cwd)
    {
        IntPtr job = CreateKillOnCloseJob();
        IntPtr processHandle = IntPtr.Zero;
        try
        {
            IntPtr stdIn = PrepareStdHandle(STD_INPUT_HANDLE, true);
            IntPtr stdOut = PrepareStdHandle(STD_OUTPUT_HANDLE, false);
            IntPtr stdErr = PrepareStdHandle(STD_ERROR_HANDLE, false);
            STARTUPINFOW si = new STARTUPINFOW();
            si.cb = Marshal.SizeOf(typeof(STARTUPINFOW));
            si.dwFlags = STARTF_USESHOWWINDOW | STARTF_USESTDHANDLES;
            si.wShowWindow = SW_HIDE;
            si.hStdInput = stdIn;
            si.hStdOutput = stdOut;
            si.hStdError = stdErr;
            PROCESS_INFORMATION pi;
            StringBuilder commandBuffer = new StringBuilder(commandLine, commandLine.Length + 1);
            bool created = CreateProcessAsUserW(token, null, commandBuffer, IntPtr.Zero, IntPtr.Zero, true, CREATE_SUSPENDED, IntPtr.Zero, cwd, ref si, out pi);
            if (!created)
            {
                throw new Exception("CreateProcessAsUserW failed (" + FormatWin32(LastError()) + ") for cwd " + cwd);
            }
            processHandle = pi.hProcess;
            if (!AssignProcessToJobObject(job, pi.hProcess))
            {
                int code = LastError();
                TerminateProcess(pi.hProcess, 1);
                CloseHandle(pi.hThread);
                CloseHandle(pi.hProcess);
                processHandle = IntPtr.Zero;
                throw new Exception("AssignProcessToJobObject failed (" + FormatWin32(code) + ")");
            }
            if (ResumeThread(pi.hThread) == 0xFFFFFFFF)
            {
                int code = LastError();
                CloseHandle(pi.hThread);
                TerminateProcess(pi.hProcess, 1);
                CloseHandle(pi.hProcess);
                processHandle = IntPtr.Zero;
                throw new Exception("ResumeThread failed (" + FormatWin32(code) + ")");
            }
            CloseHandle(pi.hThread);
            uint waitResult = WaitForSingleObject(pi.hProcess, INFINITE);
            if (waitResult == 0xFFFFFFFF) throw new Exception("WaitForSingleObject failed (" + FormatWin32(LastError()) + ")");
            uint exitCode;
            if (!GetExitCodeProcess(pi.hProcess, out exitCode))
            {
                throw new Exception("GetExitCodeProcess failed (" + FormatWin32(LastError()) + ")");
            }
            return exitCode;
        }
        finally
        {
            if (processHandle != IntPtr.Zero) CloseHandle(processHandle);
            CloseHandle(job); // KILL_ON_JOB_CLOSE reaps any stragglers in the job
        }
    }

    // ---- Argument parsing ------------------------------------------------
    sealed class Options
    {
        public string Mode = "";
        public string Workspace = "";
        public string WorkspaceSid = "";
        public string TempRoot = "";
        public string TempSid = "";
        public string Application = "";
        public string CommandLine = "";
        public string Cwd = "";
        public List<string> ExtraRoots = new List<string>();
        public bool Check;
        public bool Cleanup;
        public bool PrepareOnly;
        public string StatusFile = "";
    }

    static Options ParseArgs(string[] args)
    {
        Options o = new Options();
        int i = 0;
        while (i < args.Length)
        {
            string token = args[i];
            if (token == "--check") { o.Check = true; i++; continue; }
            if (token == "--cleanup") { o.Cleanup = true; i++; continue; }
            if (token == "--prepare-only") { o.PrepareOnly = true; i++; continue; }
            if (i + 1 >= args.Length) throw new Exception("missing value after " + token);
            string value = args[i + 1];
            switch (token)
            {
                case "--mode": o.Mode = value; break;
                case "--workspace-base64": o.Workspace = DecodeUtf8(value); break;
                case "--workspace-sid": o.WorkspaceSid = value; break;
                case "--extra-root-base64": o.ExtraRoots.Add(DecodeUtf8(value)); break;
                case "--temp-root-base64": o.TempRoot = DecodeUtf8(value); break;
                case "--temp-sid": o.TempSid = value; break;
                case "--application-base64": o.Application = DecodeUtf8(value); break;
                case "--command-line-base64": o.CommandLine = DecodeUtf16(value); break;
                case "--cwd-base64": o.Cwd = DecodeUtf8(value); break;
                case "--status-file-base64": o.StatusFile = DecodeUtf8(value); break;
                default: throw new Exception("unknown argument: " + token);
            }
            i += 2;
        }
        return o;
    }

    static void RequireDirectory(string label, string path)
    {
        if (String.IsNullOrEmpty(path) || !Directory.Exists(path)) throw new Exception(label + " is not an existing directory: " + path);
    }

    static bool IsInsideOrEqual(string parent, string child)
    {
        string p = Path.GetFullPath(parent).TrimEnd('\\', '/') + "\\";
        string c = Path.GetFullPath(child).TrimEnd('\\', '/') + "\\";
        return c.StartsWith(p, StringComparison.OrdinalIgnoreCase);
    }

    static int DoCheck(Options o)
    {
        RequireDirectory("--workspace", o.Workspace);
        if (String.IsNullOrEmpty(o.WorkspaceSid)) throw new Exception("missing --workspace-sid");
        IntPtr workspaceSid = SidFromString(o.WorkspaceSid);
        IntPtr lowLabel = SidFromString("S-1-16-4096");
        IntPtr world = SidFromString("S-1-1-0");
        SecuritySnapshot snap = ReadSecurity(o.Workspace);
        try
        {
            bool hasGrant = HasAce(snap.Dacl, ACE_TYPE_ALLOW, SUB_CONTAINERS_AND_OBJECTS_INHERIT, GRANT_MASK, workspaceSid);
            bool hasDeny = HasAce(snap.Dacl, ACE_TYPE_DENY, CONTAINER_INHERIT_ACE, FILE_DELETE_CHILD, world);
            bool hasLabel = HasAce(snap.LabelAcl, ACE_TYPE_MANDATORY_LABEL, SUB_CONTAINERS_AND_OBJECTS_INHERIT, SYSTEM_MANDATORY_LABEL_NO_WRITE_UP, lowLabel);
            bool ok = hasGrant && hasDeny && hasLabel;
            Console.Out.WriteLine("ok=" + (ok ? "1" : "0") + " hasGrant=" + (hasGrant ? "1" : "0") + " hasDeny=" + (hasDeny ? "1" : "0") + " hasLowLabel=" + (hasLabel ? "1" : "0"));
            return 0;
        }
        finally
        {
            FreeSnapshot(snap);
        }
    }

    // --prepare-only: grant standing workspace ACLs and report whether Low label
    // could be set, WITHOUT spawning the command and WITHOUT crashing on Win32 5
    // label denials. Used by JS to decide confined vs fallback before executing.
    static int DoPrepare(Options o)
    {
        RequireDirectory("--workspace", o.Workspace);
        if (String.IsNullOrEmpty(o.WorkspaceSid)) throw new Exception("missing --workspace-sid");
        IntPtr workspaceSid = SidFromString(o.WorkspaceSid);
        IntPtr lowLabelSid = SidFromString("S-1-16-4096");
        IntPtr worldSid = SidFromString("S-1-1-0");
        bool daclOk = true;
        bool labelOk = true;
        List<string> roots = new List<string>();
        roots.Add(o.Workspace);
        roots.AddRange(o.ExtraRoots);
        for (int i = 0; i < roots.Count; i++)
        {
            if (!Directory.Exists(roots[i])) continue;
            try
            {
                if (!GrantWrite(roots[i], workspaceSid, lowLabelSid, worldSid)) labelOk = false;
            }
            catch (Exception)
            {
                daclOk = false;
            }
        }
        string json = "{\"daclOk\":" + (daclOk ? "true" : "false") + ",\"labelApplied\":" + (labelOk ? "true" : "false") + "}";
        if (!String.IsNullOrEmpty(o.StatusFile)) File.WriteAllBytes(o.StatusFile, System.Text.Encoding.UTF8.GetBytes(json));
        Console.Out.WriteLine("prepare=1");
        return 0;
    }

    static int DoCleanup(Options o)
    {
        RequireDirectory("--workspace", o.Workspace);
        if (String.IsNullOrEmpty(o.WorkspaceSid)) throw new Exception("missing --workspace-sid");
        IntPtr workspaceSid = SidFromString(o.WorkspaceSid);
        List<string> roots = new List<string>();
        roots.Add(o.Workspace);
        roots.AddRange(o.ExtraRoots);
        for (int i = 0; i < roots.Count; i++)
        {
            if (!Directory.Exists(roots[i])) continue;
            RevokeWrite(roots[i], workspaceSid);
        }
        Console.Out.WriteLine("cleanup=1");
        return 0;
    }

    static int Run(Options o)
    {
        if (o.Mode != "workspace-write" && o.Mode != "read-only") throw new Exception("unknown mode: " + o.Mode);
        if (String.IsNullOrEmpty(o.CommandLine)) throw new Exception("missing --command-line-base64");
        RequireDirectory("--workspace", o.Workspace);
        string cwd = String.IsNullOrEmpty(o.Cwd) ? o.Workspace : o.Cwd;
        RequireDirectory("--cwd", cwd);

        IntPtr lowLabelSid = SidFromString("S-1-16-4096");
        IntPtr worldSid = SidFromString("S-1-1-0");
        IntPtr currentToken = OpenCurrentToken();
        IntPtr logonSid = FindLogonSid(currentToken);

        List<IntPtr> restricting = new List<IntPtr>();
        restricting.Add(logonSid);
        restricting.Add(worldSid);

        string createdTempRoot = null;
        IntPtr workspaceSid = IntPtr.Zero;
        IntPtr tempSid = IntPtr.Zero;
        if (o.Mode == "workspace-write")
        {
            if (String.IsNullOrEmpty(o.WorkspaceSid) || String.IsNullOrEmpty(o.TempSid)) throw new Exception("workspace-write requires --workspace-sid and --temp-sid");
            if (String.IsNullOrEmpty(o.TempRoot)) throw new Exception("workspace-write requires --temp-root-base64");
            if (IsInsideOrEqual(o.Workspace, o.TempRoot)) throw new Exception("temp root must be outside the workspace");
            workspaceSid = SidFromString(o.WorkspaceSid);
            tempSid = SidFromString(o.TempSid);
            restricting.Add(workspaceSid);
            restricting.Add(tempSid);

            // Standing grant on the workspace root + optional extra roots.
            GrantWrite(o.Workspace, workspaceSid, lowLabelSid, worldSid);
            for (int i = 0; i < o.ExtraRoots.Count; i++)
            {
                GrantWrite(o.ExtraRoots[i], workspaceSid, lowLabelSid, worldSid);
            }
            // Revocable grant on a fresh private temp directory for this run.
            Directory.CreateDirectory(o.TempRoot);
            createdTempRoot = o.TempRoot;
            GrantWrite(o.TempRoot, tempSid, lowLabelSid, worldSid);
            Environment.SetEnvironmentVariable("TMP", o.TempRoot);
            Environment.SetEnvironmentVariable("TEMP", o.TempRoot);
        }

        IntPtr restrictedToken = CreateRestricted(currentToken, restricting);
        RestrictTokenIntegrity(restrictedToken, lowLabelSid);
        // New objects created by the child (e.g. anonymous pipes) inherit the
        // token default DACL; grant it the restricting write SID (workspace SID
        // under workspace-write, Everyone under read-only) so pipe creation
        // passes the write-restricted access check while object creation stays
        // gated by the parent container's DACL.
        GrantTokenDefaultDacl(restrictedToken, o.Mode == "workspace-write" ? workspaceSid : worldSid);

        uint exitCode;
        try
        {
            exitCode = RunChild(restrictedToken, o.CommandLine, cwd);
        }
        finally
        {
            try { CloseHandle(restrictedToken); } catch (Exception) { }
        }

        // Revoke the revocable temp grant and remove the private temp dir.
        if (createdTempRoot != null)
        {
            try
            {
                RevokeWrite(createdTempRoot, tempSid);
            }
            catch (Exception ex)
            {
                Console.Error.WriteLine(RunnerSignature + ": cleanup: " + ex.Message);
            }
            try
            {
                if (Directory.Exists(createdTempRoot)) Directory.Delete(createdTempRoot, true);
            }
            catch (Exception ex)
            {
                Console.Error.WriteLine(RunnerSignature + ": cleanup: " + ex.Message);
            }
        }
        return unchecked((int)exitCode);
    }

    static int Main(string[] args)
    {
        try
        {
            Options o = ParseArgs(args);
            if (o.PrepareOnly) return DoPrepare(o);
            if (o.Check) return DoCheck(o);
            if (o.Cleanup) return DoCleanup(o);
            SetConsoleCtrlHandler(IntPtr.Zero, true);
            return Run(o);
        }
        catch (Exception ex)
        {
            Console.Error.WriteLine(RunnerSignature + ": " + ex.Message);
            return ExitRunnerError;
        }
        finally
        {
            FreeAll();
        }
    }
}
