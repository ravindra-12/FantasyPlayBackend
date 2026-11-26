import type { Handler } from "../shared/route.js";
import { historyQuery } from "./user.validation.js";
import type { UserService } from "./user.service.js";

export class UserController {
    constructor(private users: UserService) {}
    profile: Handler = (_, res) =>
        this.users.profile(res.locals.session.userId);
    updateProfile: Handler = (req, res) =>
        this.users.updateProfile(res.locals.session.userId, req.body.name);
    settings: Handler = (_, res) =>
        this.users.settings(res.locals.session.userId);
    updateSettings: Handler = (req, res) =>
        this.users.settings(res.locals.session.userId, req.body);
    storeAvatar: Handler = (req, res) =>
        this.users.storeAvatar(res.locals.session.userId, req.file);
    readAvatar: Handler = async (_, res) => {
        res.type("webp").send(
            await this.users.avatar(res.locals.session.userId),
        );
    };
    stats: Handler = () => this.users.stats();
    history: Handler = (req, res) => {
        const query = historyQuery.parse(req.query);
        const result = this.users.history();
        res.locals.meta = { ...query, total: result.total };
        return result.items;
    };
    deleteAccount: Handler = (_, res) =>
        this.users.requestDeletion(res.locals.session.userId);
}
