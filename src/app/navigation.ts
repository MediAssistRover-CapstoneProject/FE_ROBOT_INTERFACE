export type RootStackParamList = {
  Home:
    | {
        showMap?: boolean;
        sosReturnNotice?: string;
        sosReturnAt?: number;
      }
    | undefined;
  Emergency:
    | {
        mapId?: string;
        xM?: number;
        yM?: number;
        roomCode?: string;
        roomName?: string;
        destinationName?: string;
      }
    | undefined;
  Logistics: undefined;
};

