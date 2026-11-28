import type { Metadata } from "next";
export const metadata: Metadata = { title:"Kinwell · Care workspace", description:"A shared family medication schedule, dose check-ins and health readings.", icons:{icon:"/favicon.svg"} };
export default function RootLayout({children}: Readonly<{children: React.ReactNode}>) { return <html lang="en"><body>{children}</body></html>; }