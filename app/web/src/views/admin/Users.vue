<script setup>
/**
 * 用户权限：列表 + 新建 / 重置密码 / 禁用启用 / 删除
 */
import { ref, reactive, computed, onMounted } from 'vue';
import { adminApi } from '@/api';
import { toastSuccess, toastError } from '@/composables/useToast';
import { formatTime } from '@/composables/useFormat';
import RhModal from '@/components/RhModal.vue';
import KbIcon from '@/components/kb/KbIcon.vue';

const ROLES = [
  { key: 'admin', label: '发布管理员', desc: '拥有全部模块的读写权限' },
  { key: 'operator', label: '内容运营', desc: '可管理产品、文档、视频与安装包' },
  { key: 'user', label: '终端用户', desc: '仅可浏览门户内容' },
];

const loading = ref(true);
const error = ref('');
const list = ref([]);
const busy = ref(false);

const creating = ref(false);
const form = reactive({ username: '', password: '', display_name: '', email: '', role: 'operator' });
const errors = reactive({ username: '', password: '', email: '' });

const resetting = ref(null);
const resetPassword = ref('');
const resetError = ref('');

const removing = ref(null);

const roleMap = computed(() => Object.fromEntries(ROLES.map((r) => [r.key, r.label])));

async function load() {
  loading.value = true;
  error.value = '';
  try {
    list.value = (await adminApi.users()) || [];
  } catch (e) {
    error.value = e?.message || '加载用户列表失败';
    toastError(error.value);
  } finally {
    loading.value = false;
  }
}

function openCreate() {
  Object.assign(form, { username: '', password: '', display_name: '', email: '', role: 'operator' });
  Object.assign(errors, { username: '', password: '', email: '' });
  creating.value = true;
}

/** 逐字段校验（失焦时即时提示，提交时整体校验） */
function validateField(field) {
  if (field === 'username') {
    errors.username = form.username.trim() ? '' : '用户名必填';
  } else if (field === 'password') {
    errors.password = form.password.length >= 6 ? '' : '密码至少 6 位';
  } else if (field === 'email') {
    errors.email = !form.email.trim() || /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(form.email.trim())
      ? ''
      : '邮箱格式不正确';
  }
}

function validate() {
  validateField('username');
  validateField('password');
  validateField('email');
  return !errors.username && !errors.password && !errors.email;
}

async function submitCreate() {
  if (!validate()) return;
  busy.value = true;
  try {
    await adminApi.createUser({
      username: form.username.trim(),
      password: form.password,
      display_name: form.display_name.trim() || form.username.trim(),
      email: form.email.trim() || undefined,
      role: form.role,
    });
    toastSuccess('用户已创建');
    creating.value = false;
    load();
  } catch (e) {
    toastError(e?.message || '创建用户失败');
  } finally {
    busy.value = false;
  }
}

function openReset(row) {
  resetting.value = row;
  resetPassword.value = '';
  resetError.value = '';
}

async function submitReset() {
  if (resetPassword.value.length < 6) {
    resetError.value = '密码至少 6 位';
    return;
  }
  busy.value = true;
  try {
    await adminApi.updateUser(resetting.value.id, { password: resetPassword.value });
    toastSuccess('密码已重置');
    resetting.value = null;
  } catch (e) {
    toastError(e?.message || '重置密码失败');
  } finally {
    busy.value = false;
  }
}

async function toggleStatus(row) {
  const next = row.status === 'active' ? 'disabled' : 'active';
  busy.value = true;
  try {
    await adminApi.updateUser(row.id, { status: next });
    toastSuccess(next === 'active' ? '用户已启用' : '用户已禁用');
    load();
  } catch (e) {
    toastError(e?.message || '操作失败');
  } finally {
    busy.value = false;
  }
}

async function changeRole(row, role) {
  if (role === row.role) return;
  busy.value = true;
  try {
    await adminApi.updateUser(row.id, { role });
    toastSuccess('角色已更新');
    load();
  } catch (e) {
    toastError(e?.message || '更新角色失败');
  } finally {
    busy.value = false;
  }
}

async function confirmRemove() {
  const row = removing.value;
  if (!row) return;
  busy.value = true;
  try {
    await adminApi.deleteUser(row.id);
    toastSuccess('用户已删除');
    removing.value = null;
    load();
  } catch (e) {
    toastError(e?.message || '删除用户失败');
  } finally {
    busy.value = false;
  }
}

onMounted(load);
</script>

<template>
  <div class="space-y-4">
    <!-- 页头 -->
    <div class="rh-page-head">
      <div>
        <h2 class="rh-page-title">用户权限</h2>
        <p class="rh-page-sub">共 <b>{{ list.length }}</b> 个账号 · 按角色分配管理权限</p>
      </div>
      <div class="rh-page-actions">
        <button class="rh-btn-secondary" :disabled="loading" @click="load">
          <KbIcon name="refresh" :size="14" />刷新
        </button>
        <button class="rh-btn-primary" @click="openCreate">
          <KbIcon name="plus" :size="15" />新建用户
        </button>
      </div>
    </div>

    <!-- 角色说明：一条三栏说明带，用发丝线分隔，不做三张并列小卡 -->
    <div class="rh-card-flat grid grid-cols-1 sm:grid-cols-3 divide-y sm:divide-y-0 sm:divide-x divide-ink-200/70">
      <div v-for="(r, i) in ROLES" :key="r.key" class="px-4 py-3 flex items-start gap-2.5">
        <span class="mt-0.5 text-ink-300">
          <KbIcon :name="i === 0 ? 'lock' : i === 1 ? 'edit' : 'eye'" :size="15" />
        </span>
        <div class="min-w-0">
          <p class="text-[13px] font-medium text-ink-900">{{ r.label }}</p>
          <p class="text-xs text-ink-500 mt-0.5 leading-relaxed">{{ r.desc }}</p>
        </div>
      </div>
    </div>

    <!-- 列表 -->
    <div class="rh-card-flat overflow-hidden">
      <div v-if="loading" class="p-5 space-y-3">
        <div v-for="i in 4" :key="i" class="h-10 rounded bg-paper-200 animate-pulse" />
      </div>

      <div v-else-if="error" class="rh-empty">
        <div class="rh-empty-mark"><KbIcon name="alert" :size="20" /></div>
        <p class="rh-empty-title">用户列表加载失败</p>
        <p class="rh-empty-desc">{{ error }}</p>
        <button class="rh-btn-secondary rh-btn-sm mt-4" @click="load">重新加载</button>
      </div>

      <div v-else-if="!list.length" class="rh-empty">
        <div class="rh-empty-mark"><KbIcon name="users" :size="20" /></div>
        <p class="rh-empty-title">还没有用户</p>
        <p class="rh-empty-desc">创建账号并分配角色</p>
        <button class="rh-btn-primary rh-btn-sm mt-4" @click="openCreate">
          <KbIcon name="plus" :size="14" />新建用户
        </button>
      </div>

      <div v-else class="rh-scroll-x">
        <table class="rh-table min-w-[920px]">
          <thead>
            <tr>
              <th>用户名</th>
              <th>姓名</th>
              <th>邮箱</th>
              <th>角色</th>
              <th>状态</th>
              <th>最后登录</th>
              <th class="text-right">操作</th>
            </tr>
          </thead>
          <tbody>
            <tr v-for="row in list" :key="row.id">
              <td class="whitespace-nowrap">
                <div class="flex items-center gap-2">
                  <span
                    class="w-6 h-6 rounded grid place-items-center text-[11px] font-semibold bg-paper-200 text-ink-600 shrink-0"
                  >{{ (row.username || '?').slice(0, 1).toUpperCase() }}</span>
                  <span class="font-medium text-ink-900">{{ row.username }}</span>
                </div>
              </td>
              <td class="text-ink-700 whitespace-nowrap">{{ row.display_name || '—' }}</td>
              <td class="text-ink-500 whitespace-nowrap text-xs">{{ row.email || '—' }}</td>
              <td class="whitespace-nowrap">
                <select
                  class="rh-select !py-1 !text-xs !w-[124px]"
                  :value="row.role"
                  :disabled="busy"
                  @change="changeRole(row, $event.target.value)"
                >
                  <option v-for="r in ROLES" :key="r.key" :value="r.key">{{ r.label }}</option>
                </select>
              </td>
              <td class="whitespace-nowrap">
                <span
                  class="rh-tag"
                  :class="
                    row.status === 'active'
                      ? 'bg-brand-50 text-brand-700 ring-brand-200'
                      : 'bg-paper-200 text-ink-500 ring-ink-200'
                  "
                >
                  {{ row.status === 'active' ? '正常' : '已禁用' }}
                </span>
              </td>
              <td class="whitespace-nowrap text-ink-500 text-xs">{{ formatTime(row.last_login_at) }}</td>
              <td class="text-right whitespace-nowrap">
                <div class="inline-flex items-center gap-0.5">
                  <button
                    class="rh-btn-ghost rh-btn-sm !px-2 !text-[12px]"
                    :disabled="busy"
                    @click="toggleStatus(row)"
                  >{{ row.status === 'active' ? '禁用' : '启用' }}</button>
                  <button class="rh-iconbtn" title="重置密码" @click="openReset(row)">
                    <KbIcon name="lock" :size="15" />
                  </button>
                  <button class="rh-iconbtn is-danger" title="删除用户" @click="removing = row">
                    <KbIcon name="trash" :size="15" />
                  </button>
                </div>
              </td>
            </tr>
          </tbody>
        </table>
      </div>
    </div>

    <!-- 新建用户 -->
    <RhModal v-model="creating" title="新建用户" size="md">
      <div class="space-y-4">
        <div class="grid grid-cols-1 sm:grid-cols-2 gap-4">
          <div>
            <label class="rh-label">用户名 <span class="text-clay-600">*</span></label>
            <input
              v-model.trim="form.username"
              type="text"
              class="rh-input"
              placeholder="登录账号"
              @blur="validateField('username')"
            />
            <p v-if="errors.username" class="rh-field-error">{{ errors.username }}</p>
          </div>
          <div>
            <label class="rh-label">姓名</label>
            <input v-model.trim="form.display_name" type="text" class="rh-input" placeholder="显示名称" />
          </div>
        </div>
        <div class="grid grid-cols-1 sm:grid-cols-2 gap-4">
          <div>
            <label class="rh-label">密码 <span class="text-clay-600">*</span></label>
            <input
              v-model="form.password"
              type="password"
              class="rh-input"
              placeholder="至少 6 位"
              autocomplete="new-password"
              @blur="validateField('password')"
            />
            <p v-if="errors.password" class="rh-field-error">{{ errors.password }}</p>
          </div>
          <div>
            <label class="rh-label">邮箱</label>
            <input
              v-model.trim="form.email"
              type="email"
              class="rh-input"
              placeholder="user@example.com"
              @blur="validateField('email')"
            />
            <p v-if="errors.email" class="rh-field-error">{{ errors.email }}</p>
          </div>
        </div>
        <div>
          <label class="rh-label">角色</label>
          <div class="space-y-2">
            <label
              v-for="r in ROLES"
              :key="r.key"
              class="flex items-start gap-2.5 rounded-md border border-ink-200 px-3 py-2.5 cursor-pointer transition-colors"
              :class="form.role === r.key ? 'border-brand-500 bg-brand-50/60' : 'hover:bg-paper-100'"
            >
              <input v-model="form.role" type="radio" :value="r.key" class="mt-0.5 accent-brand-600" />
              <span>
                <span class="block text-sm text-ink-900">{{ r.label }}</span>
                <span class="block text-xs text-ink-500 mt-0.5">{{ r.desc }}</span>
              </span>
            </label>
          </div>
        </div>
      </div>
      <template #footer>
        <button class="rh-btn-secondary" @click="creating = false">取消</button>
        <button class="rh-btn-primary" :disabled="busy" @click="submitCreate">创建用户</button>
      </template>
    </RhModal>

    <!-- 重置密码 -->
    <RhModal
      :model-value="!!resetting"
      title="重置密码"
      size="sm"
      @update:model-value="resetting = null"
    >
      <p class="text-sm text-ink-700">
        为用户 <span class="font-medium text-ink-900">{{ resetting?.username }}</span> 设置新密码。
      </p>
      <div class="mt-4">
        <label class="rh-label">新密码</label>
        <input
          v-model="resetPassword"
          type="password"
          class="rh-input"
          placeholder="至少 6 位"
          autocomplete="new-password"
        />
        <p v-if="resetError" class="rh-field-error">{{ resetError }}</p>
      </div>
      <template #footer>
        <button class="rh-btn-secondary" @click="resetting = null">取消</button>
        <button class="rh-btn-primary" :disabled="busy" @click="submitReset">确认重置</button>
      </template>
    </RhModal>

    <!-- 删除确认 -->
    <RhModal
      :model-value="!!removing"
      title="删除用户"
      size="sm"
      @update:model-value="removing = null"
    >
      <p class="text-sm text-ink-700">
        确定要删除用户
        <span class="font-medium text-ink-900">{{ removing?.username }}</span> 吗？
      </p>
      <p class="mt-2 text-xs text-ink-500">系统至少需要保留一名启用状态的管理员。</p>
      <template #footer>
        <button class="rh-btn-secondary" @click="removing = null">取消</button>
        <button class="rh-btn-danger" :disabled="busy" @click="confirmRemove">确认删除</button>
      </template>
    </RhModal>
  </div>
</template>
