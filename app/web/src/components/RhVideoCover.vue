<script setup>
/**
 * 视频封面：有图直接铺图；无图则把标题排成「书封」——
 * 居中放大、象牙白、下挂一条赤陶短线。
 * 列表页和首页共用这一份，避免两处封面各自漂移。
 *
 * 依赖祖先带 .group（悬停时播放按钮与封面图会一起变化）。
 */
import KbIcon from '@/components/kb/KbIcon.vue';

defineProps({
  cover: { type: String, default: '' },
  title: { type: String, default: '' },
  /** img 的 alt，默认取 title */
  alt: { type: String, default: '' },
});
</script>

<template>
  <div
    class="aspect-video rounded-lg relative overflow-hidden ring-1 ring-inset ring-white/5
           bg-gradient-to-br from-brand-800 via-brand-900 to-ink-950"
  >
    <img
      v-if="cover"
      :src="cover"
      :alt="alt || title"
      class="absolute inset-0 w-full h-full object-cover opacity-90 group-hover:opacity-100
             group-hover:scale-[1.02] transition-all duration-300"
      loading="lazy"
    />

    <!-- 无封面：标题居中放大，作为封面本身 -->
    <template v-else>
      <div class="absolute inset-0 rh-dots opacity-[0.10]" aria-hidden="true" />
      <!-- 中心微提亮：让标题所在那一小块比四角略亮，形成聚光 -->
      <div
        class="absolute inset-0"
        style="background: radial-gradient(115% 85% at 50% 48%, rgba(248,246,241,0.055) 0%, transparent 62%)"
        aria-hidden="true"
      />
      <p
        class="absolute inset-x-0 top-3 text-center text-[9px] font-semibold uppercase text-paper-100/30"
        style="letter-spacing: 0.2em"
      >
        Screencast
      </p>
      <div class="absolute inset-0 grid place-items-center px-7 pt-6 pb-3">
        <div class="min-w-0 text-center">
          <p class="rh-cover-title text-[21px] lg:text-[24px] font-semibold leading-[1.28] rh-line-clamp-2">
            {{ title }}
          </p>
          <span class="inline-block mt-3 w-7 h-[2px] rounded-full bg-clay-400" aria-hidden="true" />
        </div>
      </div>
    </template>

    <span
      class="absolute grid place-items-center"
      :class="cover ? 'inset-0' : 'right-2.5 bottom-2.5'"
    >
      <span
        class="rounded-full grid place-items-center ring-1 backdrop-blur transition-all
               group-hover:bg-brand-600 group-hover:ring-brand-400 group-hover:text-white"
        :class="cover
          ? 'w-11 h-11 bg-white/10 ring-white/25 text-paper-50'
          : 'w-8 h-8 bg-white/10 ring-white/20 text-paper-50/85'"
      >
        <KbIcon name="play" :size="cover ? 17 : 12" />
      </span>
    </span>
  </div>
</template>
