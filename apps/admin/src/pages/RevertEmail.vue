<script setup lang="ts">
import Loader from '@manablox/admin-sdk/components/ui/Loader.vue';
import { messageFor } from '@manablox/admin-sdk/lib/messages';
import { runWrite } from '@manablox/admin-sdk/lib/write';
import { useSessionStore } from '@manablox/admin-sdk/stores/session';
import { computed, onMounted, ref } from 'vue';
import { useRoute } from 'vue-router';
import AuthLayout from '~/components/AuthLayout.vue';
import { profile } from '~/features/users/queries';

/**
 * Redeems the link mailed to the old address after a change (`?token=`) as soon as it opens:
 * the address comes back and every session ends, this browser's too.
 */
const route = useRoute();
const session = useSessionStore();

const token = computed(() => (typeof route.query.token === 'string' ? route.query.token : ''));
const result = ref<{ email: string; restored: boolean } | null>(null);
const error = ref<string | null>(null);
const busy = ref(false);

onMounted(async () => {
  if (!token.value) return;
  await runWrite(
    async () => {
      result.value = await profile.revertEmail(token.value);
    },
    { error, busy, describe: (err) => (err instanceof Error ? messageFor(err) : 'Not undone') },
  );
  // Signed out with every other session: forget this one too.
  if (result.value && session.isAuthenticated) await session.refresh();
});
</script>

<template>
  <AuthLayout>
    <template #panel>
      <h1 class="font-display text-4xl leading-[1.05] font-bold tracking-tight lg:text-5xl">
        <span class="text-brand-100">Not you?</span><br />
        Taking it back.
      </h1>
    </template>

    <p class="mb-eyebrow">Your email address</p>
    <h2 class="mb-title mt-1">Undo the change</h2>

    <div v-if="busy" class="mt-6 flex items-center gap-3 text-sm text-surface-500" role="status">
      <Loader /> Undoing...
    </div>

    <div v-else-if="result" class="mt-4 space-y-4 text-sm text-surface-500" role="status">
      <p v-if="result.restored">
        Your account signs in with <strong class="text-surface-900 dark:text-surface-50">{{ result.email }}</strong>
        again, and every device was signed out.
      </p>
      <p v-else>
        Every device was signed out, but the address is now used by another account, so it could not
        come back. Ask an instance administrator.
      </p>
      <p>Choose a new password now: whoever changed the address may know the old one.</p>
      <RouterLink :to="{ name: 'forgot-password' }" class="mb-btn-primary mb-btn-lg w-full">Choose a new password</RouterLink>
    </div>

    <div v-else class="mt-4 space-y-4 text-sm text-surface-500" role="alert">
      <p>{{ token ? error : 'This link is not complete.' }}</p>
      <p>The link works once and for seven days. Ask an instance administrator for help.</p>
      <RouterLink :to="{ name: 'login' }" class="mb-btn-outline mb-btn-lg w-full">Sign in</RouterLink>
    </div>
  </AuthLayout>
</template>
