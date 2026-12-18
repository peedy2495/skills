# Context selection and reuse

Read when maintaining routing, handoffs or caching; ordinary tasks use their skill's selected path.

| Context | Reuse boundary | Invalidate/reload |
| --- | --- | --- |
| Shared guidance | Canonical file + content revision + selected role | Changed source, role, task scope or lost context |
| Consumer constraints | Above + consumer root + applicable ancestor/nested rules | Workspace/scope/instruction changes; never borrow another project's authority |
| Check evidence | Exact checked inputs, command and environment | Relevant changes, failure or missing evidence |
| Coordination evidence | Host + project + job/run/event + receiver, with delivery and processing kept distinct | Changed scope or lost state; reconcile on reconnect/restart per the [coordination contract](agent-coordination.md), never replay a receipt as new work |
| Catalog metadata | Existing runtime/config fingerprint | Incompatibility blocks; never authorizes discovery |
| User authorization | Recorded decision + consumer/action scope | Scope changes; never expand authority or re-ask for still-valid authorization |
| Workflow outcomes | Local consumer, task class, host model/effort, scope, policy and catalog binding | Changed rules, model, scope or sources. Only distinct attributed usage counts. |
| Account telemetry | Provider/account + dated shared observation; never a project balance | Refresh at required admission/claim; preserve other projects' reservations, keep provider units separate |

Reuse material already present; read only changed/newly applicable slices. After compaction retain source pointers and bounded verified progress, then rehydrate missing applicable contracts. Never drop required rules because a cache entry once existed. No credentials, application data or full transcripts in a shared cache.

Handoff order: role contract (worker with report schema, supervisor without) → sorted selected consumer instructions → sorted selected task references → approved plan → only stage-specific evidence. Emit a selected file once by filesystem identity, including aliases across groups; distinct files retain their own constraints. Keep administrative documents and other roles’ contracts out of handoffs. Reuse the original plan across supervised stages. Bind advice and reports to this package, stage and run. Changed selected sources invalidate the package. Stable-prefix reuse depends on actual provider behavior; never add irrelevant context, assume cache hits or discount budgets for them. Host communication/tool limits prevail.
