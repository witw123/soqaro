import { Module } from "@nestjs/common";
import { AuthModule } from "../auth/auth.module";
import { RealtimeModule } from "../realtime/realtime.module";
import { RoomCoreModule } from "../room/room-core.module";
import { PlaylistModule } from "../playlist/playlist.module";
import { RealtimeRedisSubscriber } from "./realtime-redis-subscriber.service";
import { RoomSessionLeaseService } from "./room-session-lease.service";
import { RoomSessionRegistryService } from "./room-session-registry.service";
import { SignalingGateway } from "./signaling.gateway";

@Module({
  imports: [AuthModule, RoomCoreModule, RealtimeModule, PlaylistModule],
  providers: [
    SignalingGateway,
    RoomSessionLeaseService,
    RoomSessionRegistryService,
    RealtimeRedisSubscriber
  ],
  exports: [SignalingGateway]
})
export class SignalingModule {}
