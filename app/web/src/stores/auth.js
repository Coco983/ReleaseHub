import { defineStore } from 'pinia';
import { authApi, setToken, getToken } from '@/api';

export const useAuthStore = defineStore('auth', {
  state: () => ({
    user: null,
    loading: false,
    ready: false,
  }),
  getters: {
    isLoggedIn: (s) => !!s.user,
    role: (s) => s.user?.role || 'guest',
    roleLabel: (s) =>
      ({ admin: '发布管理员', operator: '内容运营', user: '终端用户' })[s.user?.role] || '访客',
    canManage: (s) => ['admin', 'operator'].includes(s.user?.role),
    isAdmin: (s) => s.user?.role === 'admin',
  },
  actions: {
    async login(username, password) {
      this.loading = true;
      try {
        const data = await authApi.login(username, password);
        setToken(data.token);
        this.user = data.user;
        return data.user;
      } finally {
        this.loading = false;
      }
    },
    async logout() {
      try {
        await authApi.logout();
      } catch {
        /* 忽略登出失败，前端仍清理本地态 */
      }
      setToken('');
      this.user = null;
    },
    /** 启动时恢复登录态 */
    async bootstrap() {
      if (this.ready) return;
      if (!getToken()) {
        this.ready = true;
        return;
      }
      try {
        this.user = await authApi.me();
      } catch {
        setToken('');
        this.user = null;
      } finally {
        this.ready = true;
      }
    },
  },
});
