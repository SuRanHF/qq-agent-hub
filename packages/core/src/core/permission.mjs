import { ToolGrants, PRESET_LABEL } from "../shared/grants.mjs";

const asList = (v) => (Array.isArray(v) ? v.map(String) : []);

/**
 * Unified Permission Resolver:
 *   - owner_full : Owner messages (private or group) or granted full -> full engine tools + native vision
 *   - media_only : Granted media or trusted private contacts -> safe media/memory MCPs
 *   - chat_only  : Regular group members or restricted users -> text/safe-MCP only
 */
export class PermissionResolver {
  constructor({ config, dataDir, log }) {
    this.cfg = config;
    this.log = log;
    this.grants = new ToolGrants({ cfg: config, dataDir, log });
  }

  ownerUin() {
    const explicit = this.cfg.policy?.owner;
    if (explicit) return String(explicit);
    const first = asList(this.cfg.policy?.allowUsers).find((u) => u && u !== "*");
    return first ? String(first) : "";
  }

  isOwner(evt) {
    const owner = this.ownerUin();
    return Boolean(owner) && String(evt?.user_id ?? "") === owner;
  }

  scopeOf(kind, target) {
    return kind === "group" ? `g:${target.group_id}` : `p:${target.user_id}`;
  }

  isUserAllowed(evt) {
    if (this.isOwner(evt)) return true;
    const allow = asList(this.cfg.policy?.allowUsers);
    if (!allow.length) return false;
    return allow.includes("*") || allow.includes(String(evt?.user_id ?? ""));
  }

  isGroupAllowed(evt) {
    const gid = String(evt?.group_id ?? "");
    if (asList(this.cfg.policy?.blockGroups).includes(gid)) return false;
    const og = this.cfg.policy?.openGroups;
    if (og === false) {
      const allow = asList(this.cfg.policy?.allowGroups);
      return allow.includes("*") || allow.includes(gid);
    }
    if (Array.isArray(og)) {
      const combined = new Set([...asList(this.cfg.policy?.allowGroups), ...og.map(String)]);
      return combined.has("*") || combined.has(gid);
    }
    return true;
  }

  resolve({ evt, kind, target }) {
    const scope = this.scopeOf(kind, target);
    const owner = this.isOwner(evt);
    const grant = this.grants.resolve(scope);
    const uin = String(evt?.user_id ?? "");
    const restrictedList = asList(this.cfg.policy?.restrictedUsers);
    const isRestrictedPriv = kind === "private" && restrictedList.includes(uin) && !owner;

    const trustedPriv = owner || this.isUserAllowed(evt);
    let tier = "chat_only";
    if (owner || grant?.preset === "full") tier = "owner_full";
    else if (grant?.preset === "none" || isRestrictedPriv) tier = "chat_only";
    else if (grant?.preset === "media" || (kind === "private" && trustedPriv)) tier = "media_only";

    const eng = this.cfg.engine ?? this.cfg.dsh ?? {};
    const elevated = tier === "owner_full";
    const profile = elevated
      ? (eng.profile || "headless")
      : isRestrictedPriv
        ? (eng.guestProfile || eng.groupProfile || "chat-media")
        : kind === "group"
          ? (eng.groupProfile || "chat-media")
          : (eng.chatProfile || "chat");

    return {
      scope, kind, isOwner: owner, ownerly: elevated, elevated, restricted: !elevated,
      tier, profile, webAllowed: elevated, grant, presetLabel: grant ? (PRESET_LABEL[grant.preset] ?? grant.preset) : "默认",
    };
  }
}
