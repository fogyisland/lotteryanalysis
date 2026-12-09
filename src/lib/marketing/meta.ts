export const SITE = {
  name: '洛书数洛',
  nameEn: 'Luòshū',
  tagline: '九宫数理，洛书之美',
  taglineEn: 'Lottery intelligence, classical math',
  description: '开源彩票数据 + 数理预测，REST API + Web 控制台。',
  url: 'https://luoshu.dev',
  github: 'https://github.com/fogyisland/lotteryanalysis',
  games: [
    { code: 'ssq', name: '双色球',     category: '福彩' },
    { code: 'dlt', name: '超级大乐透', category: '体彩' },
    { code: '3d',  name: '福彩3D',     category: '福彩' },
    { code: 'pl3', name: '排列3',      category: '体彩' },
    { code: 'pl5', name: '排列5',      category: '体彩' },
    { code: 'qxc', name: '七星彩',     category: '体彩' },
    { code: 'kl8', name: '快乐8',      category: '福彩' },
    { code: 'qlc', name: '七乐彩',     category: '福彩' },
  ] as ReadonlyArray<{ code: string; name: string; category: '福彩' | '体彩' }>,
} as const;
