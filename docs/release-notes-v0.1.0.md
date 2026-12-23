First release of safeship: security checks for developers and small teams, on macOS and Linux.

**What it does**
- Scans code arriving by pull, clone or branch switch, and rolls back or sets aside what looks hostile
- Checks JavaScript dependencies and lockfiles for typosquats, odd download hosts and altered packages
- `safeship ps` looks for suspicious background processes and startup entries (read-only)
- First version of API protection: webhook verification and abuse detectors (in memory only, not production-ready)

**Limits**
It catches known patterns and common tricks. A new attack can get past it. It does not look inside `node_modules`, does not monitor continuously, and Windows is not supported.

**Install:** see the [quick start](https://github.com/AbdlKabeer/safeship/blob/v0.1.0/docs/quickstart.md).
