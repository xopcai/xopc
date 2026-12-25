import SwiftUI

struct ChatHeaderBarLayout: Layout {
    var spacing: CGFloat = 8

    func sizeThatFits(proposal: ProposedViewSize, subviews: Subviews, cache _: inout ()) -> CGSize {
        guard subviews.count == 3 else {
            return subviews.first?.sizeThatFits(proposal) ?? .zero
        }
        let leading = subviews[0].sizeThatFits(.unspecified)
        let trailing = subviews[2].sizeThatFits(.unspecified)
        let startSpace = leading.width > 0 ? leading.width + spacing : 0
        let endSpace = trailing.width > 0 ? trailing.width + spacing : 0
        let centerProposal: ProposedViewSize = if let totalWidth = proposal.width {
            ProposedViewSize(width: max(0, totalWidth - startSpace - endSpace), height: proposal.height)
        } else {
            .unspecified
        }
        let center = subviews[1].sizeThatFits(centerProposal)
        let width = proposal.width ?? (startSpace + center.width + endSpace)
        let height = max(leading.height, center.height, trailing.height)
        return CGSize(width: width, height: height)
    }

    func placeSubviews(in bounds: CGRect, proposal _: ProposedViewSize, subviews: Subviews, cache _: inout ()) {
        guard subviews.count == 3 else { return }
        let leadingSize = subviews[0].sizeThatFits(.unspecified)
        let trailingSize = subviews[2].sizeThatFits(.unspecified)
        let startSpace = leadingSize.width > 0 ? leadingSize.width + spacing : 0
        let endSpace = trailingSize.width > 0 ? trailingSize.width + spacing : 0
        let availableCenter = max(0, bounds.width - startSpace - endSpace)
        let centerSize = subviews[1].sizeThatFits(ProposedViewSize(width: availableCenter, height: bounds.height))

        if leadingSize.width > 0 {
            subviews[0].place(
                at: CGPoint(x: bounds.minX, y: bounds.midY),
                anchor: .leading,
                proposal: ProposedViewSize(leadingSize)
            )
        }
        if trailingSize.width > 0 {
            subviews[2].place(
                at: CGPoint(x: bounds.maxX, y: bounds.midY),
                anchor: .trailing,
                proposal: ProposedViewSize(trailingSize)
            )
        }
        if centerSize.width > 0 {
            let clampedWidth = min(centerSize.width, availableCenter)
            let centeredX = bounds.minX + (bounds.width - clampedWidth) / 2
            let clampedX = min(max(centeredX, bounds.minX + startSpace), bounds.maxX - endSpace - clampedWidth)
            subviews[1].place(
                at: CGPoint(x: clampedX, y: bounds.midY),
                anchor: .leading,
                proposal: ProposedViewSize(width: clampedWidth, height: centerSize.height)
            )
        }
    }
}
