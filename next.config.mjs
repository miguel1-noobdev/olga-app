/** @type {import('next').NextConfig} */
const nextConfig = {
  reactStrictMode: true,
  async rewrites() {
    return {
      beforeFiles: [
        {
          source: '/',
          missing: [{ type: 'query', key: 'web', value: '1' }],
          destination: '/navidad/index.html'
        }
      ]
    };
  },
  images: {
    // Immutable releases must not accumulate optimized image files on disk.
    maximumDiskCacheSize: 0,
    remotePatterns: [
      {
        protocol: 'https',
        hostname: 'lh3.googleusercontent.com',
        port: '',
        pathname: '/**'
      }
    ]
  }
};

export default nextConfig;
