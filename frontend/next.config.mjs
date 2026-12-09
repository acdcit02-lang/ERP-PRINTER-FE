const nextConfig = (phase) => ({
  distDir: phase === 'phase-development-server' ? '.next-dev' : '.next',
  allowedDevOrigins: ['192.168.29.177'],
});

export default nextConfig;
