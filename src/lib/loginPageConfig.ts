import { VISIBLE_FAQ_ITEMS, TELEGRAM_URL } from '../utils/seo.ts';

export interface LoginFaqItem {
  question: string;
  answer: string;
}

export interface LoginPageHeaderConfig {
  showAnnouncementBar: boolean;
  announcementText: string;
  announcementLink: string;
  brandBadgeText: string;
  telegramUrl: string;
  showServices: boolean;
  servicesLabel: string;
  showAbout: boolean;
  aboutLabel: string;
  showApi: boolean;
  apiLabel: string;
  showBlog: boolean;
  blogLabel: string;
  showContact: boolean;
  contactLabel: string;
  showFaq: boolean;
  faqLabel: string;
  showTelegram: boolean;
  telegramLabel: string;
  showLogin: boolean;
  loginLabel: string;
}

export interface LoginPageMainConfig {
  showHeroBadge: boolean;
  heroBadgeText: string;
  heroHeadlineLine1: string;
  heroHeadlineLine2: string;
  heroDescription: string;
  primaryCtaText: string;
  showSecondaryCta: boolean;
  secondaryCtaText: string;
  showLiveTicker: boolean;
  liveTickerTitle: string;
  liveTickerBadge: string;
  signInTabLabel: string;
  registerTabLabel: string;
  signInHeading: string;
  signInRouteHeading: string;
  signInSubtitle: string;
  signInButtonText: string;
  registerHeading: string;
  registerSubtitle: string;
  registerButtonText: string;
  forgotPasswordText: string;
  showTrustpilot: boolean;
  trustpilotScore: string;
  trustpilotLabel: string;
  trustpilotTagline: string;
  showStatsSection: boolean;
  stat1Label: string;
  stat2Label: string;
  stat3Label: string;
  stat4Label: string;
  showPlatformMarquee: boolean;
  showFaqSection: boolean;
  faqHeading: string;
  faqSubheading: string;
  faqItems: LoginFaqItem[];
}

export interface LoginPageFooterConfig {
  showFooter: boolean;
  brandDescription: string;
  telegramLabel: string;
  supportBtnLabel: string;
  col1Heading: string;
  col2Heading: string;
  col3Heading: string;
  copyrightText: string;
  showBottomLinks: boolean;
}

export interface LoginPageConfig {
  header: LoginPageHeaderConfig;
  main: LoginPageMainConfig;
  footer: LoginPageFooterConfig;
}

export const DEFAULT_LOGIN_PAGE_CONFIG: LoginPageConfig = {
  header: {
    showAnnouncementBar: false,
    announcementText: 'Instant Auto UPI & Crypto Wallet Deposits Now Live — 24/7 Automated Delivery',
    announcementLink: '/services',
    brandBadgeText: 'Since 2022',
    telegramUrl: TELEGRAM_URL,
    showServices: true,
    servicesLabel: 'Services',
    showAbout: true,
    aboutLabel: 'About Us',
    showApi: true,
    apiLabel: 'API',
    showBlog: true,
    blogLabel: 'Blog',
    showContact: true,
    contactLabel: 'Contact',
    showFaq: true,
    faqLabel: 'FAQ',
    showTelegram: true,
    telegramLabel: 'Telegram',
    showLogin: true,
    loginLabel: 'Login',
  },
  main: {
    showHeroBadge: true,
    heroBadgeText: 'MAIN SMM PROVIDER',
    heroHeadlineLine1: "India's Fastest & Most Trusted",
    heroHeadlineLine2: 'SMM Panel — SecureSMM',
    heroDescription:
      'Scale Instagram followers & Reels views, YouTube watch hours, Telegram members, and Facebook growth effortlessly on SecureSMM. Wholesale creator rates, instant auto UPI wallet top-up, refill protection, and live API v2 tracking 24/7.',
    primaryCtaText: 'Create Account',
    showSecondaryCta: true,
    secondaryCtaText: 'Browse all services',
    showLiveTicker: true,
    liveTickerTitle: 'Live Order Feed',
    liveTickerBadge: 'Server Automated',
    signInTabLabel: 'Sign in',
    registerTabLabel: 'Register',
    signInHeading: 'Welcome back',
    signInRouteHeading: 'Sign In to Your Account',
    signInSubtitle: 'Sign in to manage your orders',
    signInButtonText: 'Sign in',
    registerHeading: 'Create an account',
    registerSubtitle: 'Join thousands of active resellers today',
    registerButtonText: 'Create Account',
    forgotPasswordText: 'Forgot password?',
    showTrustpilot: true,
    trustpilotScore: '4.8',
    trustpilotLabel: '★ Trustpilot',
    trustpilotTagline: 'Trusted by thousands of resellers · 2,487 services · 24/7 support',
    showStatsSection: true,
    stat1Label: 'Orders delivered',
    stat2Label: 'Registered users',
    stat3Label: 'Active services',
    stat4Label: 'Orders today',
    showPlatformMarquee: true,
    showFaqSection: true,
    faqHeading: 'Questions, answered',
    faqSubheading: 'Everything you need to know about our services, delivery times, and reseller platform.',
    faqItems: VISIBLE_FAQ_ITEMS.map((item) => ({ ...item })),
  },
  footer: {
    showFooter: true,
    brandDescription:
      "SecureSMM (securesmm.in) is India's trusted automated SMM panel since 2022 — delivering wholesale Instagram, YouTube, Telegram, Facebook & Spotify growth with instant UPI top-ups, refill guarantees, and reseller API v2 support.",
    telegramLabel: 'Telegram',
    supportBtnLabel: '24/7 Support',
    col1Heading: 'Services',
    col2Heading: 'Company',
    col3Heading: 'Support',
    copyrightText: '© 2026 SecureSMM. All rights reserved.',
    showBottomLinks: true,
  },
};

export function cloneDefaultLoginPageConfig(): LoginPageConfig {
  return {
    header: { ...DEFAULT_LOGIN_PAGE_CONFIG.header },
    main: {
      ...DEFAULT_LOGIN_PAGE_CONFIG.main,
      faqItems: DEFAULT_LOGIN_PAGE_CONFIG.main.faqItems.map((item) => ({ ...item })),
    },
    footer: { ...DEFAULT_LOGIN_PAGE_CONFIG.footer },
  };
}

export function parseLoginPageConfig(publicSettings?: Record<string, any> | null): LoginPageConfig {
  const defaults = cloneDefaultLoginPageConfig();
  if (!publicSettings || !publicSettings.loginPageConfig) {
    return defaults;
  }

  try {
    const raw =
      typeof publicSettings.loginPageConfig === 'string'
        ? JSON.parse(publicSettings.loginPageConfig)
        : publicSettings.loginPageConfig;

    if (!raw || typeof raw !== 'object') {
      return defaults;
    }

    const header = {
      ...defaults.header,
      ...(raw.header && typeof raw.header === 'object' ? raw.header : {}),
    };

    const rawMain = raw.main && typeof raw.main === 'object' ? raw.main : {};
    const validFaqItems: LoginFaqItem[] = Array.isArray(rawMain.faqItems)
      ? rawMain.faqItems
          .filter((item: any) => item && typeof item === 'object' && (item.question || item.answer))
          .map((item: any) => ({
            question: String(item.question || ''),
            answer: String(item.answer || ''),
          }))
      : defaults.main.faqItems;

    const main: LoginPageMainConfig = {
      ...defaults.main,
      ...rawMain,
      faqItems: validFaqItems.length > 0 ? validFaqItems : defaults.main.faqItems,
    };

    const footer = {
      ...defaults.footer,
      ...(raw.footer && typeof raw.footer === 'object' ? raw.footer : {}),
    };

    return { header, main, footer };
  } catch {
    return defaults;
  }
}
