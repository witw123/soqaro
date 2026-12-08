import { Module } from "@nestjs/common";
import { AuthModule } from "../auth/auth.module";
import { RoomRealtimeBroadcaster } from "./room-realtime.broadcaster";

@Module({
  imports: [AuthModule],
  providers: [RoomRealtimeBroadcaster],
  exports: [RoomRealtimeBroadcaster]
})
export class RealtimeModule {}
