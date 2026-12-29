/** @type {import('tailwindcss').Config} */
export default {
  content: ['./index.html', './src/**/*.{vue,js}'],
  theme: {
    extend: {
      colors: {
        /* ============ 纸 Paper：画布层 ============
         * 不用纯白做底、不用冷灰做底：知识库是「读」的产品，
         * 暖白纸降低长文阅读的对比度疲劳，也让白色卡片有「贴上去」的层次。
         */
        paper: {
          50: '#FDFCF8',
          100: '#F8F6F1', // 页面底
          200: '#F1EEE6', // 分区底 / 输入框底
          300: '#E5E1D6',
        },

        /* ============ 墨 Ink：文字与边框层（暖中性，非冷灰） ============
         * 500 是正文次要色的下限（#6E675B on #F8F6F1 ≈ 4.9:1，过 WCAG AA）；
         * 400 只用于图标、装饰线、元信息，不承载需要读的长文字。
         */
        ink: {
          50: '#FAF8F4',
          100: '#F2EFE9',
          200: '#E4E0D7',
          300: '#CFC9BC',
          400: '#9A9186',
          500: '#6E675B',
          600: '#57514A',
          700: '#3F3A32',
          800: '#2A2620',
          900: '#1B1814',
          950: '#12100D',
        },

        /* ============ 主色 Pine：深松绿 ============
         * 600 为品牌主色（#1D5C47），白字对比 7.6:1；
         * 900 用于深色块（后台侧栏、深色分区），不是纯黑，保留一点绿调。
         */
        brand: {
          50: '#F1F7F4',
          100: '#DDEBE4',
          200: '#BBD8C9',
          300: '#8DBBA7',
          400: '#5B9781',
          500: '#367A61',
          600: '#1D5C47',
          700: '#164B3B',
          800: '#123C30',
          900: '#0E2E26',
          950: '#081D18',
        },

        /* ============ 点缀 Clay：赤陶 ============
         * 只做「强调」：榜单第一名、重点数字、必要提醒。
         * 不做大面积背景，否则会和品牌绿抢注意力。
         */
        clay: {
          50: '#FDF6F0',
          100: '#FAE9DA',
          200: '#F2D0B4',
          300: '#E5AC85',
          400: '#D4855A',
          500: '#BE6740',
          600: '#A34F2C',
          700: '#823F23',
        },
      },

      fontFamily: {
        sans: [
          '-apple-system', 'BlinkMacSystemFont', '"Segoe UI"', '"PingFang SC"',
          '"Hiragino Sans GB"', '"Microsoft YaHei"', '"Helvetica Neue"', 'Arial', 'sans-serif',
        ],
        mono: ['"SFMono-Regular"', 'Consolas', '"Liberation Mono"', 'Menlo', 'monospace'],
        /* 展示型数字/英文：仅用于统计大数字与英文标签，中文字符会自动回落到 sans */
        display: ['"Iowan Old Style"', '"Palatino Linotype"', 'Georgia', '"Times New Roman"', 'serif'],
      },

      boxShadow: {
        /* 阴影只用来说明「贴纸厚度」，不做浮空效果 */
        card: '0 1px 2px rgba(27, 24, 20, 0.04), 0 1px 1px rgba(27, 24, 20, 0.03)',
        lift: '0 14px 36px -14px rgba(27, 24, 20, 0.20), 0 2px 6px rgba(27, 24, 20, 0.05)',
      },

      letterSpacing: {
        tightest: '-0.032em',
        label: '0.14em',
      },

      fontSize: {
        /* 为中文小标签准备的字号：11px 以下中文会糊，统一到 11.5 */
        '2xs': ['11.5px', '1.45'],
      },

      keyframes: {
        'fade-up': { '0%': { opacity: 0, transform: 'translateY(8px)' }, '100%': { opacity: 1, transform: 'none' } },
      },
      animation: { 'fade-up': 'fade-up .32s cubic-bezier(.2,.7,.3,1) both' },
    },
  },
  plugins: [],
};
